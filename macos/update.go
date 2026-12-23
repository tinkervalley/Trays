package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func fileDigest(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// expected comes only from the authenticated, request-bound check-in response.
func updateAgent(c Config, expected, dir string) (bool, error) {
	if expected == "" {
		return false, nil
	}
	if _, err := hex.DecodeString(expected); err != nil || len(expected) != 64 {
		return false, errors.New("invalid update digest")
	}
	current := filepath.Join(dir, "trays-agent")
	installed, err := fileDigest(current)
	if err != nil || installed == expected {
		return false, err
	}
	req, err := http.NewRequest("GET", c.Server+"/mac/agent", nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	client := http.Client{Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return false, err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return false, fmt.Errorf("agent download HTTP %d", response.StatusCode)
	}
	stage, err := os.MkdirTemp(dir, "update-")
	if err != nil {
		return false, err
	}
	defer os.RemoveAll(stage)
	next := filepath.Join(stage, "trays-agent")
	out, err := os.OpenFile(next, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return false, err
	}
	const limit = 64 << 20
	n, err := io.Copy(out, io.LimitReader(response.Body, limit+1))
	closeErr := out.Close()
	if err != nil {
		return false, err
	}
	if closeErr != nil {
		return false, closeErr
	}
	digest, err := fileDigest(next)
	if err != nil || n > limit || digest != expected {
		return false, errors.New("agent integrity check failed")
	}
	if err = os.Chmod(next, 0755); err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err = exec.CommandContext(ctx, "/usr/bin/codesign", "--verify", "--all-architectures", next).Run(); err != nil {
		return false, fmt.Errorf("code signature check: %w", err)
	}
	if err = exec.CommandContext(ctx, next, "--check-config", filepath.Join(dir, "Trays.json")).Run(); err != nil {
		return false, fmt.Errorf("new agent preflight: %w", err)
	}
	// Keep the old inode available for rollback without a gap in the launchd path.
	backup := filepath.Join(stage, "previous")
	if err = os.Link(current, backup); err != nil {
		return false, err
	}
	if err = os.Rename(backup, current+".previous"); err != nil {
		return false, err
	}
	if err = os.Rename(next, current); err != nil {
		return false, err
	}
	return true, nil
}
