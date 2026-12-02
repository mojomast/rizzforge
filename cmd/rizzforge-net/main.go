// rizzforge-net runs the F1 transport proof; it does not serve the product API.
package main

import (
	"context"
	"errors"
	"fmt"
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

func run(ctx context.Context, args []string) error {
	if len(args) != 2 {
		return errors.New("usage: rizzforge-net keygen|gateway|companion private-file")
	}
	switch args[0] {
	case "keygen":
		return tailcat.WritePrivate(args[1], tailcat.NewIdentity(false))
	case "gateway":
		var f gatewayFile
		if err := tailcat.ReadPrivate(args[1], &f); err != nil {
			return err
		}
		if f.Enroll.Mode != tailcat.Enroll || f.Work.Mode != tailcat.Work || f.Enroll.Workspace != f.Work.Workspace || f.Enroll.Identity.Node.IsZero() || f.Work.Identity.Node.IsZero() ||
			f.Enroll.Identity.Node.Public() == f.Work.Identity.Node.Public() || f.Enroll.Identity.PSK.Equal(f.Work.Identity.PSK) {
			return errors.New("gateway identities must be distinct")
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
		fmt.Println("f1 gateways listening")
	case "companion":
		var f companionFile
		if err := tailcat.ReadPrivate(args[1], &f); err != nil {
			return err
		}
		if err := tailcat.ReadPrivate(f.IdentityFile, &f.Config.Identity); err != nil {
			return err
		}
		if err := tailcat.ReadPrivate(f.AddressFile, &f.Config.Address); err != nil {
			return err
		}
		c, err := tailcat.NewCompanion(f.Config)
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
	default:
		return errors.New("usage: rizzforge-net keygen|gateway|companion private-file")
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
