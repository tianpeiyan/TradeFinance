"""Private originals. The client never chooses a storage key or a filesystem path."""
import hashlib
import os
import re
import stat
import tempfile
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from . import accounts, filecheck

BLOCK = 1024 * 1024


class Unavailable(Exception):
    pass


def size_limit():
    value = os.getenv("TF_ATTACHMENT_MAX_BYTES", str(64 * BLOCK))
    if not re.fullmatch("[1-9][0-9]{0,9}", value) or int(value) >= 2**31:
        raise accounts.Invalid("请设置有效的单文件字节上限 TF_ATTACHMENT_MAX_BYTES")
    return int(value)


def directory():
    try:
        root = Path(os.environ["TF_ATTACHMENT_DIR"])
        info = root.lstat()
        if (root.is_absolute() and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o077
                and info.st_uid == os.geteuid()
                and not root.resolve().is_relative_to(Path(__file__).resolve().parents[1])):
            return root.resolve()
    except (KeyError, OSError):
        pass
    raise Unavailable("请联系管理员核对附件私有目录配置")


@contextmanager
def staged(name, source, length):
    if not length:
        raise accounts.Invalid("不能上传空文件")
    filecheck.extension(name)
    try:
        with tempfile.NamedTemporaryFile(dir=directory(), prefix=".upload-") as temp:
            digest = hashlib.sha256()
            while data := source.read(BLOCK):
                temp.write(data)
                digest.update(data)
            if temp.tell() != length:
                raise accounts.Invalid("文件传输不完整，请重试")
            temp.flush()
            mime = filecheck.validate(name, temp)
            yield temp, {"name": name, "size": length, "mime": mime, "sha256": digest.hexdigest()}
    except OSError as error:
        raise Unavailable("附件写入失败，请联系管理员核对存储") from error


@contextmanager
def publish(temp):
    # Link, never overwrite. Roll back a known failed bind. If commit acknowledgement
    # is lost the durable original must survive for reconciliation with the database.
    root = Path(temp.name).parent
    key = uuid4().hex
    os.fsync(temp.fileno())
    os.link(temp.name, root / key)
    try:
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        yield key
    except BaseException:
        (root / key).unlink()
        raise


def original(row):
    key = row["storage_key"]
    if re.fullmatch("[a-f0-9]{32}", key):
        try:
            path = directory() / key
            stream = os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb")
            try:
                info = os.fstat(stream.fileno())
                if (stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077 and info.st_size == row["byte_size"]
                        and hashlib.file_digest(stream, "sha256").hexdigest() == row["sha256_hex"]):
                    stream.seek(0)
                    return stream
            except BaseException:
                stream.close()
                raise
            stream.close()
        except OSError:
            pass
    raise Unavailable("附件原件缺失或校验不符，请联系管理员核对备份")


def verify(db):
    """Check every ready or ever-linked object, including removed evidence."""
    root = directory()
    rows = db.execute("""
        SELECT storage_key,byte_size,sha256_hex FROM attachment f
        WHERE state='ready' OR EXISTS (SELECT FROM attachment_link WHERE attachment_id=f.id)
    """).fetchall()
    for row in rows:
        original(row).close()
    keys = {r["storage_key"] for r in db.execute("SELECT storage_key FROM attachment")}
    extra = sum(path.name not in keys for path in root.iterdir())
    print(f"已核对当前及历史原件 {len(rows)} 份，目录中另有 {extra} 项待核对")
