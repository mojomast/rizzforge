package tailcat

import (
	"context"
	"errors"
	"time"

	tc "github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
)

// Keep default handoffs usable across gateway restarts. The operator can choose
// another region from the same official map when provisioning the gateways.
const defaultHostedRegionID tailcfg.DERPRegionID = 301

func resolveHostedRegion(ctx context.Context, id tailcfg.DERPRegionID) (*tailcfg.DERPRegion, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	if id == 0 {
		id = defaultHostedRegionID
	}
	info := tc.ConnInfo{RegionID: id}
	if err := info.Expand(ctx, tc.ExpandForServer); err != nil ||
		len(info.Region) != 1 || info.Region[0] == nil || info.Region[0].RegionID != id || len(info.Region[0].Nodes) == 0 {
		return nil, errors.New("Tailscale-hosted relay unavailable; check outbound connectivity and the configured region")
	}
	return info.Region[0], nil
}

// Hosted handoffs carry only a region ID. The companion resolves it using
// Tailcat's official map, so a handoff cannot supply its own relay endpoints.
func hostedAddress(addr tc.Addr, id tailcfg.DERPRegionID) (tc.Addr, error) {
	info, err := tc.ParseAddr(addr)
	if err != nil {
		return "", err
	}
	info.Region = nil
	info.RegionID = id
	return info.Addr(), nil
}
