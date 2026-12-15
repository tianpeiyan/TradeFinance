package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"
)

const title = "外贸财务工作台 · R6.1"

var kernel = syscall.NewLazyDLL("kernel32.dll")
var cancelled = errors.New("取消")

func wide(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }

func message(body string, flags uintptr) uintptr {
	result, _, _ := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0,
		uintptr(unsafe.Pointer(wide(body))), uintptr(unsafe.Pointer(wide(title))), flags|0x10000)
	return result
}

func choose(list []browser) (browser, error) {
	prompt := "仅首次建立空白专用配置。若已有账本，请取消并联系交付人员。\n\n"
	if len(list) == 2 {
		switch message(prompt+"选择后固定使用该浏览器。\n是：Edge（推荐）　否：Chrome　取消：退出", 3|32) {
		case 6:
			return list[0], nil
		case 7:
			return list[1], nil
		}
	} else if message(prompt+"确认使用 "+list[0].name+"？", 1|32) == 1 {
		return list[0], nil
	}
	return browser{}, cancelled
}

func run() error {
	mode := "book"
	if len(os.Args) > 1 {
		if len(os.Args) != 2 || (os.Args[1] != "--test" && os.Args[1] != "--restore") {
			return errors.New("入口参数无效，请使用原快捷方式。")
		}
		mode = os.Args[1][2:]
	}
	local := os.Getenv("LOCALAPPDATA")
	if !filepath.IsAbs(local) {
		return unavailable
	}
	root := filepath.Join(local, "TradeFinance", mode)
	// A second shortcut signals only the running launcher in this Windows session.
	// Never infer trust from a response on an already occupied HTTP port.
	name := wide(`Local\TradeFinance-R6.1-` + mode)
	event, _, status := kernel.NewProc("CreateEventW").Call(0, 0, 0, uintptr(unsafe.Pointer(name)))
	if event == 0 {
		return errors.New("无法检查工作台是否已启动。")
	}
	defer syscall.CloseHandle(syscall.Handle(event))
	if status == syscall.ERROR_ALREADY_EXISTS {
		if ok, _, _ := kernel.NewProc("SetEvent").Call(event); ok == 0 {
			return errors.New("请返回已打开的工作台。")
		}
		return nil
	}
	server, err := start()
	if err != nil {
		return err
	}
	defer server.Close()
	fmt.Println(title, origin, mode)
	fmt.Println("使用期间请保留此窗口。导出备份、看到「已保存」并关闭工作台后，关闭本窗口即可停止服务。")
	var opened time.Time
	for {
		if time.Since(opened) > 3*time.Second {
			l, err := prepare(root, mode, choose)
			if err == cancelled {
				return nil
			}
			if err == nil {
				cmd := exec.Command(l.exe, l.args()...)
				if cmd.Start() != nil {
					err = errors.New("无法打开原浏览器，请联系交付人员检查安装和专用配置。")
				} else {
					opened = time.Now()
					go cmd.Wait()
				}
			}
			if err != nil {
				if opened.IsZero() {
					return err
				}
				message(err.Error(), 16)
			}
		}
		if _, err := syscall.WaitForSingleObject(syscall.Handle(event), syscall.INFINITE); err != nil {
			return errors.New("工作台已停止，请重新启动。")
		}
	}
}

func main() {
	if err := run(); err != nil {
		message(err.Error(), 16)
		os.Exit(1)
	}
}
