"""Validate an original before binding. No extraction, conversion or preview."""
import re
import struct
import unicodedata
import zlib
from typing import BinaryIO
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

import pikepdf
from lxml import etree
from PIL import Image

from .accounts import Invalid

MIME = {
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}
MIB = 1024 * 1024
PACKAGE = "http://schemas.openxmlformats.org/package/2006"
RELATIONS = ("http://schemas.openxmlformats.org/officeDocument/2006/relationships",
             "http://purl.oclc.org/ooxml/officeDocument/relationships")


def extension(name):
    # Preserve the original name, but accept only a portable, visible basename.
    folded = unicodedata.normalize("NFKC", name)
    if (not folded or folded != folded.strip() or folded.startswith(".")
            or re.search(r'[<>:"/\\|?*]', folded)
            or any(unicodedata.category(c)[0] == "C" or c in "\u2028\u2029" for c in name)
            or re.fullmatch(r"CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]", folded.split(".")[0].rstrip().upper())
            or len(name.encode()) > 255):
        raise Invalid("请使用普通文件名，不能包含路径、特殊字符或超过 255 字节")
    kind = name.rpartition(".")[2].lower()
    if "." not in name or kind not in MIME:
        raise Invalid("仅支持 DOCX、XLSX、PDF、PNG 和 JPEG 文件")
    return kind


def image(stream, kind):
    fmt = "PNG" if kind == "png" else "JPEG"
    end = b"\x00\x00\x00\x00IEND\xaeB\x60\x82" if fmt == "PNG" else b"\xff\xd9"
    stream.seek(-len(end), 2)
    if stream.read() != end:
        raise Invalid("图片不完整或格式与扩展名不符")
    with Image.open(stream, formats=[fmt]) as picture:
        if picture.width * picture.height > 50_000_000:
            raise Invalid("请使用不超过 5000 万像素的图片")
        if getattr(picture, "is_animated", False):
            raise Invalid("请使用静态图片")
        picture.verify()
    # Verification alone does not decode the image data (and is a no-op for JPEG).
    with Image.open(stream, formats=[fmt]) as picture:
        picture.load()


def pdf(stream):
    header = stream.read(9)
    size = stream.seek(0, 2)
    stream.seek(max(0, size - 1024))
    if not re.match(rb"%PDF-(1\.[0-7]|2\.0)\s", header) or not stream.read().rstrip().endswith(b"%%EOF"):
        raise Invalid("PDF 格式不符或文件不完整")
    stream.seek(0)
    # Check the xref and page tree without decompressing arbitrary embedded media.
    with pikepdf.Pdf.open(stream, attempt_recovery=False) as document:
        if document.is_encrypted or not document.pages or document.get_warnings():
            raise Invalid("请使用未加密、完整且有页面的 PDF")


def xml(archive, name):
    if archive.getinfo(name).file_size > 8 * MIB:
        raise Invalid("Office 主文档结构过大")
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, decompress=False)
    root = etree.fromstring(archive.read(name), parser)
    if root.getroottree().docinfo.doctype:
        raise Invalid("Office 文件中包含不支持的文档类型声明")
    return root


def relations(archive, path, *roles):
    root = xml(archive, path)
    if root.tag != f"{{{PACKAGE}/relationships}}Relationships":
        raise Invalid("Office 文件缺少关联信息")
    accepted = {base + "/" + role for base in RELATIONS for role in roles}
    return {item.attrib["Id"]: item.attrib["Target"]
            for item in root.findall(f"{{{PACKAGE}/relationships}}Relationship")
            if item.get("Type") in accepted and item.get("TargetMode", "Internal") == "Internal"}


def main_part(archive, kind):
    word = kind == "docx"
    part = "word/document.xml" if word else "xl/workbook.xml"
    types = xml(archive, "[Content_Types].xml")
    overrides = types.findall(f"{{{PACKAGE}/content-types}}Override")
    declared = [x.get("ContentType") for x in overrides if x.get("PartName") == "/" + part]
    targets = list(relations(archive, "_rels/.rels", "officeDocument").values())
    if (types.tag != f"{{{PACKAGE}/content-types}}Types" or declared != [MIME[kind] + ".main+xml"]
            or targets not in ([part], ["/" + part])):
        raise Invalid("Office 文件与扩展名不符或缺少主文档")
    root = xml(archive, part)
    family = "wordprocessingml" if word else "spreadsheetml"
    tag, child = ("document", "body") if word else ("workbook", "sheets/sheet")
    ns = etree.QName(root).namespace
    if (ns not in (f"http://schemas.openxmlformats.org/{family}/2006/main", f"http://purl.oclc.org/ooxml/{family}/main")
            or root.tag != f"{{{ns}}}{tag}" or root.find(child, {"": ns}) is None):
        raise Invalid("Office 文件缺少正文或工作表")
    if not word:
        links = relations(archive, "xl/_rels/workbook.xml.rels", "worksheet", "chartsheet", "dialogsheet")
        for sheet in root.iterfind(child, {"": ns}):
            key = sheet.get(f"{{{RELATIONS[0]}}}id") or sheet.get(f"{{{RELATIONS[1]}}}id")
            target = links[key]
            path = target[1:] if target.startswith("/") else "xl/" + target
            if not path.endswith(".xml") or not archive.getinfo(path).file_size:
                raise Invalid("Excel 工作表内容缺失")


def zip_count(stream):
    # Bound the central directory before ZipFile constructs an object for every member.
    if stream.read(4) != b"PK\x03\x04":
        raise Invalid("请使用未加密的 DOCX 或 XLSX 文件")
    size = stream.seek(0, 2)
    stream.seek(max(0, size - 22 - 65535))  # End record plus optional ZIP comment.
    end = stream.read()
    offset = end.rfind(b"PK\x05\x06")
    if offset < 0 or len(end) - offset < 22:
        raise Invalid("Office 文件不完整")
    count, directory, start, comment = struct.unpack_from("<HIIH", end, offset + 10)
    if (count > 4096 or directory > 2 * MIB or start + directory + 22 + comment != size
            or len(end) - offset != 22 + comment):
        raise Invalid("Office 文件目录过大或不完整")
    return count


def office(stream, kind):
    count = zip_count(stream)
    with ZipFile(stream) as archive:
        entries = archive.infolist()
        if count != len(entries) or sum(i.file_size for i in entries) > 256 * MIB:
            raise Invalid("Office 文件目录不符或展开后超过 256 MiB")
        names = set()
        for info in entries:
            name = info.filename.casefold()
            if (info.flag_bits & 1 or info.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or name in names or name.startswith("/") or "\\" in name or ".." in name.split("/")
                    or name.endswith("vbaproject.bin")):
                raise Invalid("请使用未加密、不含宏且结构正常的 Office 文件")
            names.add(name)
        if archive.testzip() is not None:
            raise Invalid("Office 文件校验失败")
        main_part(archive, kind)


def validate(name: str, stream: BinaryIO) -> str:
    kind = extension(name)
    stream.seek(0)
    try:
        if kind in ("docx", "xlsx"):
            office(stream, kind)
        elif kind == "pdf":
            pdf(stream)
        else:
            image(stream, kind)
    except Invalid:
        raise
    except (BadZipFile, ValueError, KeyError, SyntaxError, OSError, EOFError, RuntimeError,
            struct.error, zlib.error, Image.DecompressionBombError, pikepdf.PikepdfError):
        raise Invalid("文件内容与格式不符、已损坏或无法读取") from None
    finally:
        stream.seek(0)
    return MIME[kind]
