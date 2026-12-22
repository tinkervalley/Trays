package main

/*
#cgo LDFLAGS: -lcups
#include <stdlib.h>
#include <cups/cups.h>
static const char *option(cups_dest_t *p, const char *k) {
 return cupsGetOption(k,p->num_options,p->options);
}
static const char *uri(cups_dest_t *p){return option(p,"device-uri");}
static const char *model(cups_dest_t *p){return option(p,"printer-make-and-model");}
static const char *description(cups_dest_t *p){return option(p,"printer-info");}
static int localQueue(cups_dest_t *p){
 const char *type=option(p,"printer-type");
 return !p->instance && !(type && (atoi(type)&CUPS_PRINTER_DISCOVERED));
}
*/
import "C"
import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os/exec"
	"regexp"
	"strings"
	"time"
	"unsafe"
)

type Printer struct {
	Name        string `json:"name"`
	Driver      string `json:"driver"`
	Port        string `json:"port"`
	Description string `json:"description,omitempty"`
}

type systemCUPS struct{}

func (systemCUPS) inventory() ([]Printer, error) {
	var dests *C.cups_dest_t
	count := C.cupsGetDests2(nil, &dests)
	if count < 0 || (count == 0 && C.cupsLastError() >= 0x400 && C.cupsLastError() != 0x406) {
		return nil, errors.New("local CUPS inventory unavailable")
	}
	defer C.cupsFreeDests(count, dests)
	printers := []Printer{}
	items := unsafe.Slice(dests, int(count))
	for i := range items {
		p := &items[i]
		if C.localQueue(p) == 0 {
			continue
		}
		uri := C.GoString(C.uri(p))
		if strings.HasPrefix(uri, "dnssd://") && !strings.Contains(uri, "@") {
			uri = strings.SplitN(uri, "?", 2)[0]
		} else if parsed, err := url.Parse(uri); err == nil && parsed.Scheme != "" {
			parsed.User = nil
			parsed.RawQuery = ""
			parsed.Fragment = ""
			uri = parsed.String()
		} else {
			uri = ""
		}
		printers = append(printers, Printer{C.GoString(p.name), C.GoString(C.model(p)), uri, C.GoString(C.description(p))})
	}
	return printers, nil
}

var safeName = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}$`)

func (systemCUPS) run(args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/sbin/lpadmin", args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL=C"}
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("lpadmin: %v %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}
