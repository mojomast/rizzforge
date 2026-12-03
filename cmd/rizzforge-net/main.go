// rizzforge-net runs the F1 fixture and the gated T02 local ingress proof.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/mojomast/rizzforge/internal/tailcat"
)

type gatewayFile struct {
	Enroll, Work                       tailcat.GatewayConfig
	EnrollAddressFile, WorkAddressFile string
}

type companionFile struct {
	Config                    tailcat.CompanionConfig
	IdentityFile, AddressFile string
}

type readFile struct {
	Companion                   companionFile
	Target, Bearer, LastEventID string
}

const usage = "usage: rizzforge-net keygen|gateway-keygen|gateway|companion|t02-read|contributor-* private-file"

func openCompanion(f companionFile) (*tailcat.Companion, error) {
	if err := tailcat.ReadPrivate(f.IdentityFile, &f.Config.Identity); err != nil {
		return nil, err
	}
	if err := tailcat.ReadPrivate(f.AddressFile, &f.Config.Address); err != nil {
		return nil, err
	}
	return tailcat.NewCompanion(f.Config)
}

func run(ctx context.Context, args []string) error {
	if len(args) != 2 {
		return errors.New(usage)
	}
	switch args[0] {
	case "keygen":
		return tailcat.WritePrivate(args[1], tailcat.NewIdentity(false))
	case "gateway-keygen":
		identity := tailcat.NewIdentity(true)
		if err := tailcat.WritePrivate(args[1], identity); err != nil {
			return err
		}
		fmt.Println(identity.Node.Public())
		return nil
	case "gateway":
		var f gatewayFile
		if err := tailcat.ReadPrivate(args[1], &f); err != nil {
			return err
		}
		if f.Enroll.Mode != tailcat.Enroll || f.Work.Mode != tailcat.Work || f.Enroll.Workspace != f.Work.Workspace || f.Enroll.Identity.Node.IsZero() || f.Work.Identity.Node.IsZero() ||
			f.Enroll.Identity.Node.Public() == f.Work.Identity.Node.Public() || f.Enroll.Identity.PSK.Equal(f.Work.Identity.PSK) {
			return errors.New("gateway identities must be distinct")
		}
		contributor := f.Work.Contributor != nil
		if contributor != (f.Enroll.Contributor != nil) || (contributor && (!contributorEnabled() || f.Enroll.Contributor.Origin != f.Work.Contributor.Origin || f.Enroll.Contributor.Hop.ClientKeyFile == f.Work.Contributor.Hop.ClientKeyFile || f.Enroll.Contributor.Hop.ClientCertFile == f.Work.Contributor.Hop.ClientCertFile)) {
			return errors.New("contributor gateway disabled or invalid")
		}
		if contributor && ((f.Enroll.Region == nil) != (f.Work.Region == nil) || f.Enroll.Contributor.HostedRegionID != f.Work.Contributor.HostedRegionID) {
			return errors.New("enrollment and work gateways must use the same contributor relay profile")
		}
		live := f.Work.LocalIngress != nil
		if live != (f.Enroll.LocalIngress != nil) || (live && os.Getenv("RIZZFORGE_T02_LOCAL") != "1") {
			return errors.New("local ingress disabled")
		}
		e, err := tailcat.StartGateway(ctx, f.Enroll)
		if err != nil {
			return err
		}
		defer e.Close()
		w, err := tailcat.StartGateway(ctx, f.Work)
		if err != nil {
			return err
		}
		defer w.Close()
		if err := tailcat.WritePrivate(f.EnrollAddressFile, e.Address()); err != nil {
			return err
		}
		if err := tailcat.WritePrivate(f.WorkAddressFile, w.Address()); err != nil {
			return err
		}
		if contributor {
			fmt.Println("contributor gateways listening")
		} else if live {
			fmt.Println("t02 gateways listening")
		} else {
			fmt.Println("f1 gateways listening")
		}
	case "companion":
		var f companionFile
		if err := tailcat.ReadPrivate(args[1], &f); err != nil {
			return err
		}
		if f.Config.LocalIngress || f.Config.Contributor != "" {
			return errors.New("local ingress requires t02-read")
		}
		c, err := openCompanion(f)
		if err != nil {
			return err
		}
		defer c.Close()
		if f.Config.Mode == tailcat.Work {
			probe, cancel := context.WithTimeout(ctx, 8*time.Second)
			err := c.Activate(probe)
			cancel()
			if err != nil {
				return err
			}
		}
		local, err := c.Listen()
		if err != nil {
			return err
		}
		fmt.Println(local)
	case "t02-read":
		if os.Getenv("RIZZFORGE_T02_LOCAL") != "1" {
			return errors.New("local ingress disabled")
		}
		var f readFile
		if err := tailcat.ReadPrivate(args[1], &f); err != nil {
			return err
		}
		if !f.Companion.Config.LocalIngress {
			return errors.New("local ingress configuration required")
		}
		c, err := openCompanion(f.Companion)
		if err != nil {
			return err
		}
		defer c.Close()
		if f.Companion.Config.Mode == tailcat.Work {
			probe, cancel := context.WithTimeout(ctx, 8*time.Second)
			err := c.Activate(probe)
			cancel()
			if err != nil {
				return err
			}
		}
		res, err := c.ReadLocal(ctx, f.Target, f.Bearer, f.LastEventID)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return fmt.Errorf("local ingress HTTP %d", res.StatusCode)
		}
		if _, err := io.Copy(os.Stdout, res.Body); err != nil {
			return errors.New("local ingress stream interrupted")
		}
		return nil
	case "contributor-start", "contributor-confirm", "contributor-listen", "contributor-agent-credential":
		return runContributor(ctx, args[0], args[1])
	default:
		return errors.New(usage)
	}
	<-ctx.Done()
	return nil
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
