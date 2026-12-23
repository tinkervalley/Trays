package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"time"
)

const root = "/Library/Application Support/Trays/"

//go:embed VERSION
var version string

type Config struct{ Server, Token, PublicKey string }
type Queue struct{ Name, URL string }
type Plan struct {
	AgentDigest        string
	Desired            []Queue
	Remove             []Printer
	Blocks             []string
	Interval, Revision int
	Nonce              string
}
type Report struct {
	AgentVersion string    `json:"agentVersion"`
	Host         string    `json:"host"`
	Platform     string    `json:"platform"`
	Scope        string    `json:"scope"`
	Phase        string    `json:"phase"`
	Nonce        string    `json:"nonce"`
	Revision     int       `json:"revision"`
	Printers     []Printer `json:"printers"`
	Verified     []string  `json:"verified"`
	Actions      []string  `json:"actions"`
	Errors       []string  `json:"errors"`
}
type spooler interface {
	inventory() ([]Printer, error)
	run(...string) error
}

func readConfig(path string) (Config, error) {
	var c Config
	data, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if json.Unmarshal(data, &c) != nil {
		return c, errors.New("invalid Trays.json")
	}
	u, err := url.Parse(c.Server)
	key, e := base64.StdEncoding.DecodeString(c.PublicKey)
	token, t := hex.DecodeString(c.Token)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && u.Scheme != "http") || e != nil || len(key) != ed25519.PublicKeySize || t != nil || len(token) != 32 {
		return c, errors.New("invalid Trays enrollment settings")
	}
	return c, nil
}

// Bind even an HTTP response to this exact inventory, host and fresh nonce.
func signedMessage(body, data []byte) []byte {
	digest := sha256.Sum256(body)
	return append(digest[:], data...)
}
func send(c Config, r Report) (Plan, error) {
	var plan Plan
	nonce := make([]byte, 32)
	if _, err := rand.Read(nonce); err != nil {
		return plan, err
	}
	r.AgentVersion = strings.TrimSpace(version)
	r.Nonce = hex.EncodeToString(nonce)
	body, err := json.Marshal(r)
	if err != nil {
		return plan, err
	}
	req, err := http.NewRequest("POST", c.Server+"/agent", bytes.NewReader(body))
	if err != nil {
		return plan, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	client := http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return plan, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return plan, fmt.Errorf("Trays HTTP %d", res.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return plan, err
	}
	key, _ := base64.StdEncoding.DecodeString(c.PublicKey)
	sig, err := base64.StdEncoding.DecodeString(res.Header.Get("X-Trays-Signature"))
	if err != nil || !ed25519.Verify(key, signedMessage(body, data), sig) {
		return plan, errors.New("unverified deployment response")
	}
	if json.Unmarshal(data, &plan) != nil || plan.Nonce != r.Nonce || plan.Interval < 5 || plan.Interval > 1440 || plan.Revision < 1 {
		return plan, errors.New("invalid or stale plan")
	}
	return plan, nil
}

func target(raw string) (string, string) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "ipp" && u.Scheme != "ipps") || !strings.HasPrefix(u.Path, "/printers/") || u.RawQuery != "" || u.Fragment != "" {
		return "", ""
	}
	name := strings.TrimPrefix(u.Path, "/printers/")
	if !safeName.MatchString(name) {
		return "", ""
	}
	port := u.Port()
	if port == "" {
		port = "631"
	}
	return strings.ToLower(u.Hostname() + ":" + port + "/" + name), name
}
func matching(list []Printer, q Queue) (*Printer, error) {
	addr, name := target(q.URL)
	if addr == "" || strings.TrimSpace(q.Name) == "" || strings.ContainsAny(q.Name, "\x00\r\n") {
		return nil, errors.New("invalid queue")
	}
	var conflict bool
	for i, p := range list {
		other, _ := target(p.Port)
		if addr == other {
			if strings.HasPrefix(q.URL, "ipps:") && !strings.HasPrefix(p.Port, "ipps:") {
				return nil, errors.New("existing connection uses plain IPP")
			}
			return &list[i], nil
		}
		if strings.EqualFold(name, p.Name) || strings.EqualFold(p.Description, q.Name) {
			conflict = true
		}
	}
	if conflict {
		return nil, errors.New("existing queue has a different address")
	}
	return nil, nil
}
func reconcile(sp spooler, r *Report, p Plan) error {
	r.Revision = p.Revision
	for _, q := range p.Desired {
		existing, err := matching(r.Printers, q)
		if err == nil && existing == nil {
			_, id := target(q.URL)
			err = sp.run("-p", id, "-D", q.Name, "-E", "-v", q.URL, "-m", "everywhere", "-o", "printer-is-shared=false")
			if err == nil {
				r.Actions = append(r.Actions, "Installed "+q.Name)
			}
		}
		if err != nil {
			r.Errors = append(r.Errors, q.Name+": "+err.Error())
		}
	}
	list, err := sp.inventory()
	if err != nil {
		return err
	}
	for _, q := range p.Desired {
		printer, err := matching(list, q)
		if err == nil && printer != nil {
			r.Verified = append(r.Verified, q.URL)
		} else {
			r.Errors = append(r.Errors, "Could not verify "+q.Name)
		}
	}
	if len(p.Blocks) == 0 && len(r.Errors) == 0 && len(r.Verified) > 0 {
		for _, old := range p.Remove {
			if !safeName.MatchString(old.Name) || old.Port == "" {
				r.Errors = append(r.Errors, "Cannot verify removal of "+old.Name)
				continue
			}
			current, err := sp.inventory()
			if err != nil {
				return err
			}
			found := false
			for _, v := range current {
				if v.Name == old.Name && v.Port == old.Port && v.Driver == old.Driver {
					found = true
				}
			}
			for _, q := range p.Desired {
				addr, _ := target(q.URL)
				other, _ := target(old.Port)
				replacement, e := matching(current, q)
				if addr == other || e != nil || replacement == nil {
					found = false
				}
			}
			if !found {
				r.Errors = append(r.Errors, "Removal deferred for "+old.Name)
				continue
			}
			if err = sp.run("-x", old.Name); err != nil {
				r.Errors = append(r.Errors, err.Error())
				continue
			}
			r.Actions = append(r.Actions, "Removed "+old.Name)
		}
	}
	r.Printers, err = sp.inventory()
	if err == nil && len(p.Remove) > 0 && len(r.Errors) == 0 {
		for _, old := range p.Remove {
			for _, v := range r.Printers {
				if v.Name == old.Name {
					r.Errors = append(r.Errors, "Still installed: "+v.Name)
				}
			}
		}
	}
	return err
}
func syncOnce(c Config, sp spooler, host string) (int, string, error) {
	list, err := sp.inventory()
	if err != nil {
		return 0, "", err
	}
	report := Report{Host: host, Scope: "Computer", Platform: "macOS", Phase: "before", Printers: list}
	plan, err := send(c, report)
	if err != nil {
		return 0, "", err
	}
	if err = reconcile(sp, &report, plan); err != nil {
		return 0, "", err
	}
	report.Phase = "after"
	_, err = send(c, report)
	if len(report.Errors) > 0 {
		log.Print(report.Errors)
	}
	return plan.Interval, plan.AgentDigest, err
}
func main() {
	if len(os.Args) == 3 && os.Args[1] == "--check-config" {
		if _, err := readConfig(os.Args[2]); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "--inventory" {
		list, err := (systemCUPS{}).inventory()
		if err != nil {
			log.Fatal(err)
		}
		json.NewEncoder(os.Stdout).Encode(list)
		return
	}
	if os.Geteuid() != 0 {
		log.Fatal("run through the Trays LaunchDaemon")
	}
	c, err := readConfig(root + "Trays.json")
	if err != nil {
		log.Fatal(err)
	}
	for {
		minutes := 5
		data, err := exec.Command("/usr/sbin/scutil", "--get", "LocalHostName").Output()
		if err == nil {
			var n int
			var digest string
			n, digest, err = syncOnce(c, systemCUPS{}, strings.TrimSpace(string(data)))
			if err == nil {
				minutes = n
				if changed, updateErr := updateAgent(c, digest, root); updateErr != nil {
					log.Printf("Update deferred, retaining current agent: %v", updateErr)
				} else if changed {
					log.Print("Updated Trays. Restarting via launchd.")
					return
				}
			}
		}
		if err != nil {
			log.Printf("Check-in failed: %v. Retrying in five minutes.", err)
		} else {
			log.Printf("Check-in complete. Next sync in %d minutes.", minutes)
		}
		time.Sleep(time.Duration(minutes) * time.Minute)
	}
}
