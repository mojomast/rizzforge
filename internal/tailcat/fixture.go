package tailcat

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gorilla/websocket"
	"tailscale.com/types/key"
)

func serveFixture(w http.ResponseWriter, r *http.Request, peer key.NodePublic) {
	switch r.URL.Path {
	case "/f1/discover", "/f1/diagnostics":
		fmt.Fprintln(w, "f1 enrollment fixture")
	case "/f1/whoami":
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(struct{ Peer key.NodePublic }{peer})
	case "/f1/events":
		var id uint64
		if last := r.Header.Get("Last-Event-ID"); last != "" {
			var err error
			id, err = strconv.ParseUint(last, 10, 63)
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		stream(r, func() error {
			id++
			ctl := http.NewResponseController(w)
			if err := ctl.SetWriteDeadline(time.Now().Add(time.Second)); err != nil {
				return err
			}
			if _, err := fmt.Fprintf(w, "id: %d\ndata: synthetic\n\n", id); err != nil {
				return err
			}
			return ctl.Flush()
		})
	case "/f1/socket":
		// This handler is only reachable through an authenticated Tailcat listener;
		// the companion validates browser Origin and does not forward it.
		u := websocket.Upgrader{HandshakeTimeout: time.Second}
		c, err := u.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		stream(r, func() error {
			if err := c.SetWriteDeadline(time.Now().Add(time.Second)); err != nil {
				return err
			}
			return c.WriteMessage(websocket.TextMessage, []byte("synthetic"))
		})
	}
}

func stream(r *http.Request, send func() error) {
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for r.Context().Err() == nil {
		if send() != nil {
			return
		}
		select {
		case <-tick.C:
		case <-r.Context().Done():
			return
		}
	}
}
