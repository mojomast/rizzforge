package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/mojomast/rizzforge/internal/tailcat"
)

func contributorEnabled() bool { return os.Getenv("RIZZFORGE_CONTRIBUTOR_LOCAL") == "1" }

type contributorFile struct {
	Companion                                companionFile
	Join                                     tailcat.JoinInput
	AttemptFile, Receipt, OutputFile, Origin string
}

func runContributor(ctx context.Context, command, file string) error {
	if !contributorEnabled() {
		return errors.New("contributor transport disabled")
	}
	var f contributorFile
	if err := tailcat.ReadPrivate(file, &f); err != nil {
		return err
	}
	if f.Companion.Config.Contributor == "" {
		return errors.New("contributor configuration required")
	}
	c, err := openCompanion(f.Companion)
	if err != nil {
		return err
	}
	defer c.Close()
	probe, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	switch command {
	case "contributor-start":
		attempt, err := c.BeginJoin(probe, f.Join)
		if err != nil {
			return err
		}
		if err = tailcat.WritePrivate(f.OutputFile, attempt); err != nil {
			return err
		}
		fmt.Println("Waiting for owner approval. Verify the device fingerprint from the protected attempt file with the owner.")
	case "contributor-confirm":
		var attempt tailcat.JoinAttempt
		if err = tailcat.ReadPrivate(f.AttemptFile, &attempt); err != nil {
			return err
		}
		joined, err := c.CompleteJoin(probe, attempt, f.Receipt)
		if err != nil {
			return err
		}
		if err = tailcat.WritePrivate(f.OutputFile, joined); err != nil {
			return err
		}
		fmt.Println("Enrollment confirmed. Start the companion to connect.")
	case "contributor-agent-credential":
		if err = c.Activate(probe); err != nil {
			return err
		}
		credential, err := c.ContributorAgentCredential(probe)
		if err != nil {
			return err
		}
		// This is a separate process from the running agent companion. A new proof
		// must not replace an existing transport proof/session (see gateway).
		return tailcat.WritePrivate(f.OutputFile, credential)
	case "contributor-listen":
		if err = c.Activate(probe); err != nil {
			return err
		}
		local, err := c.ListenContributor(f.Origin, f.OutputFile)
		if err != nil {
			return err
		}
		if f.Companion.Config.Contributor == "human" {
			fmt.Println("Open workspace in a dedicated browser profile:", local)
		} else {
			fmt.Println("Agent API listener ready")
		}
		<-ctx.Done()
	}
	return nil
}
