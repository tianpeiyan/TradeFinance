package main

import (
	"bytes"
	"embed"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const address = "127.0.0.1:17863"
const origin = "http://" + address

// build.py creates this directory from a clean production build, never the checkout.
//
//go:embed site
var site embed.FS

func serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	if r.Host != address || (r.Method != "GET" && r.Method != "HEAD") {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	path := r.URL.Path
	var mime string
	switch {
	case path == "/":
		path, mime = "/index.html", "text/html; charset=utf-8"
	case strings.HasSuffix(path, ".js"):
		mime = "text/javascript; charset=utf-8"
	case strings.HasSuffix(path, ".css"):
		mime = "text/css; charset=utf-8"
	default:
		http.NotFound(w, r)
		return
	}
	b, err := site.ReadFile("site" + path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Write(b)
}

func start() (*http.Server, error) {
	listener, err := net.Listen("tcp4", address)
	if err != nil {
		return nil, errors.New("无法占用本机端口 17863。请关闭占用程序或其他版本的工作台后重试。未打开网页。")
	}
	s := &http.Server{Handler: http.HandlerFunc(serve), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
	go s.Serve(listener)
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 4 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get(origin)
	if err == nil {
		defer resp.Body.Close()
		got, readErr := io.ReadAll(resp.Body)
		want, fileErr := site.ReadFile("site/index.html")
		if resp.StatusCode == 200 && readErr == nil && fileErr == nil && bytes.Equal(got, want) {
			return s, nil
		}
	}
	s.Close()
	return nil, errors.New("本机工作台未就绪，请关闭后重新启动。")
}
