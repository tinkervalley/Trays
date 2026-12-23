package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

type fake struct {
	list  []Printer
	calls int
	fail  bool
}

func (f *fake) inventory() ([]Printer, error) { return f.list, nil }
func (f *fake) run(a ...string) error {
	f.calls++
	if f.fail {
		return errors.New("simulated CUPS error")
	}
	if a[0] == "-x" {
		for i, p := range f.list {
			if p.Name == a[1] {
				f.list = append(f.list[:i], f.list[i+1:]...)
				return nil
			}
		}
		return errors.New("not found")
	}
	if a[0] != "-p" || a[8] != "everywhere" {
		return errors.New("unexpected arguments")
	}
	f.list = append(f.list, Printer{Name: a[1], Description: a[3], Port: a[6], Driver: "AirPrint"})
	return nil
}

var queue = Queue{"Studio – Large Format", "ipp://print.example:631/printers/studio"}
var old = Printer{Name: "old", Port: "usb://device", Driver: "legacy"}

func TestInstallVerifyCleanup(t *testing.T) {
	f := &fake{list: []Printer{old}}
	p := Plan{Desired: []Queue{queue}, Remove: []Printer{old}}
	r := Report{Printers: f.list}
	if err := reconcile(f, &r, p); err != nil || len(r.Errors) > 0 || len(r.Verified) != 1 || len(f.list) != 1 || f.list[0].Description != queue.Name || f.calls != 2 {
		t.Fatal(err, r)
	}
	f.list[0].Name = "other"
	f.list[0].Port = "ipps://print.example/printers/studio"
	r = Report{Printers: f.list}
	if err := reconcile(f, &r, Plan{Desired: p.Desired}); err != nil || len(r.Verified) != 1 || f.calls != 2 {
		t.Fatal(err, r)
	}
}
func TestNoUnsafeRemoval(t *testing.T) {
	for _, mode := range []string{"failure", "inventory", "changed", "conflict", "blocked", "invalid"} {
		f := &fake{list: []Printer{old}}
		p := Plan{Desired: []Queue{queue}, Remove: []Printer{old}}
		switch mode {
		case "failure":
			f.fail = true
		case "inventory":
			p.Desired = nil
		case "changed":
			f.list[0].Port = "usb://new"
		case "conflict":
			f.list = append(f.list, Printer{Name: "studio", Port: "usb://new"})
		case "blocked":
			p.Blocks = []string{"stale"}
		case "invalid":
			p.Desired[0].URL = "file:///tmp/data"
		}
		r := Report{Printers: f.list}
		if err := reconcile(f, &r, p); err != nil || len(f.list) == 0 || f.list[0].Name != "old" {
			t.Fatal(mode, r)
		}
	}
}
func TestRejectUntrustedPlan(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	for _, mode := range []string{"unsigned", "replayed", "mutated", "wrong request"} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			body, _ := io.ReadAll(req.Body)
			var r Report
			json.Unmarshal(body, &r)
			if mode == "replayed" {
				r.Nonce = "previous"
			}
			if mode == "wrong request" {
				body = []byte("other")
			}
			data, _ := json.Marshal(Plan{Desired: []Queue{queue}, Nonce: r.Nonce, Revision: 1, Interval: 30})
			sig := ed25519.Sign(priv, signedMessage(body, data))
			if mode != "unsigned" {
				w.Header().Set("X-Trays-Signature", base64.StdEncoding.EncodeToString(sig))
			}
			if mode == "mutated" {
				data = append(data, ' ')
			}
			w.Write(data)
		}))
		f := &fake{list: []Printer{}}
		_, _, err := syncOnce(Config{Server: srv.URL, PublicKey: base64.StdEncoding.EncodeToString(pub)}, f, "test")
		srv.Close()
		if err == nil || f.calls > 0 {
			t.Fatal(mode)
		}
	}
}

// Only an explicitly provided disposable server is used in the cross-language test.
func TestTraysServer(t *testing.T) {
	path := os.Getenv("TRAYS_TEST_CONFIG")
	if path == "" {
		t.Skip("no temporary server")
	}
	c, err := readConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	f := &fake{list: []Printer{old}}
	n, digest, err := syncOnce(c, f, "Mac-Test")
	if err != nil || n != 30 || f.calls != 1 || len(f.list) != 2 {
		t.Fatal(n, err, f)
	}
	dir := t.TempDir()
	if err := os.WriteFile(dir+"/trays-agent", []byte("old"), 0700); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	if err := os.WriteFile(dir+"/Trays.json", data, 0600); err != nil {
		t.Fatal(err)
	}
	if changed, err := updateAgent(c, digest, dir); !changed || err != nil {
		t.Fatal("update", err)
	}
	if changed, err := updateAgent(c, digest, dir); changed || err != nil {
		t.Fatal("unchanged", err)
	}
	prior, _ := os.ReadFile(dir + "/trays-agent.previous")
	if string(prior) != "old" {
		t.Fatal("missing previous version")
	}
	if changed, err := updateAgent(c, "0000000000000000000000000000000000000000000000000000000000000000", dir); changed || err == nil {
		t.Fatal("incorrect digest accepted")
	}
	if after, _ := fileDigest(dir + "/trays-agent"); after != digest {
		t.Fatal("failed download replaced installed file")
	}
}
