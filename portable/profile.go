package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

type browser struct{ name, exe string }

func installed() []browser {
	var available []browser
	for _, b := range []browser{{"Edge", "Microsoft/Edge/Application/msedge.exe"}, {"Chrome", "Google/Chrome/Application/chrome.exe"}} {
		for _, key := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
			dir := os.Getenv(key)
			path := filepath.Join(dir, filepath.FromSlash(b.exe))
			if filepath.IsAbs(dir) && regular(path) {
				available = append(available, browser{b.name, path})
				break
			}
		}
	}
	return available
}

func regular(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

type launch struct{ exe, profile, url string }

func (l launch) args() []string {
	return []string{"--user-data-dir=" + l.profile, "--profile-directory=Default", "--no-first-run", "--no-default-browser-check", "--disable-sync", "--app=" + l.url}
}

var unavailable = errors.New("专用配置缺失、损坏或无法写入。请联系交付人员检查原 Windows 用户和配置，勿清理数据或改用其他入口。")

// Keep the browser choice and a random profile identity outside both the
// program folder and Chromium's own profile. Never repair by creating an empty profile.
func prepare(root, mode string, choose func([]browser) (browser, error)) (launch, error) {
	var l launch
	pin := filepath.Join(root, "browser.txt")
	l.profile = filepath.Join(root, "Profile")
	list := installed()
	data, err := os.ReadFile(pin)
	if os.IsNotExist(err) {
		if _, err := os.Stat(root); !os.IsNotExist(err) {
			return l, unavailable
		}
		if len(list) == 0 {
			return l, errors.New("未在常用安装目录找到 Edge 或 Chrome，请联系交付人员检查浏览器。")
		}
		selected, err := choose(list)
		if err != nil {
			return l, err
		}
		token := make([]byte, 16)
		if _, err := rand.Read(token); err != nil {
			return l, unavailable
		}
		id := mode + "-" + hex.EncodeToString(token)
		if os.MkdirAll(root, 0700) != nil || os.Mkdir(l.profile, 0700) != nil ||
			os.WriteFile(pin, []byte(selected.name+"\n"+id), 0600) != nil {
			return l, unavailable
		}
		l.exe = selected.exe
		l.url = origin + "/#init-" + id
		return l, nil
	}
	name, id, ok := strings.Cut(string(data), "\n")
	if err != nil || !ok || !strings.HasPrefix(id, mode+"-") || len(id) != len(mode)+33 {
		return l, unavailable
	}
	if _, err := hex.DecodeString(id[len(mode)+1:]); err != nil {
		return l, unavailable
	}
	for _, b := range list {
		if b.name == name {
			l.exe = b.exe
		}
	}
	if l.exe == "" {
		return l, errors.New("找不到原来选定的浏览器。请恢复原浏览器，勿直接更换浏览器或配置。")
	}
	if !regular(filepath.Join(l.profile, "Local State")) || !regular(filepath.Join(l.profile, "Default", "Preferences")) {
		return l, unavailable
	}
	probe, err := os.CreateTemp(filepath.Join(l.profile, "Default"), "tf-write-")
	if err != nil {
		return l, unavailable
	}
	probe.Close()
	os.Remove(probe.Name())
	l.url = origin + "/#open-" + id
	return l, nil
}
