package tailcat

import (
	"runtime"
	"testing"

	tc "github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
)

func TestHostedAddressPreservesGatewayTrustMaterial(t *testing.T) {
	id := NewIdentity(true)
	full := tc.ConnInfo{
		ServerPublic: tc.NodePublic{NodePublic: id.Node.Public()},
		PresharedKey: id.PSK,
		Region: []*tailcfg.DERPRegion{{
			RegionID: 301,
			Nodes:    []*tailcfg.DERPNode{{HostName: "relay.example.test"}},
		}},
	}
	addr, err := hostedAddress(full.Addr(), 301)
	if err != nil {
		t.Fatal("could not make a hosted handoff")
	}
	info, err := tc.ParseAddr(addr)
	if err != nil || len(info.Region) != 0 || info.RegionID != 301 ||
		info.ServerPublic != full.ServerPublic || info.ServerDiscoPublic != full.ServerDiscoPublic ||
		!info.PresharedKey.Equal(id.PSK) {
		t.Fatal("hosted handoff did not preserve the region ID and gateway trust material")
	}
}

func TestContributorRelayAddressPolicy(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("contributor companion runs on Linux")
	}
	id := NewIdentity(true)
	info := tc.ConnInfo{ServerPublic: tc.NodePublic{NodePublic: id.Node.Public()}, PresharedKey: id.PSK, RegionID: 301}
	hosted := info.Addr()
	info.RegionID = 0
	info.Region = []*tailcfg.DERPRegion{{Nodes: []*tailcfg.DERPNode{{HostName: "relay.example.test"}}}}
	custom := info.Addr()
	info.Region[0].Nodes[0] = &tailcfg.DERPNode{HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none"}
	local := info.Addr()
	info.RegionID = 301
	mixed := info.Addr()
	info.Region = nil
	info.RegionID = -1
	auto := info.Addr()
	cfg := CompanionConfig{Mode: Work, Workspace: "fixture", Identity: NewIdentity(false), Gateway: id.Node.Public(), Contributor: "human"}
	for _, trial := range []struct {
		name    string
		address tc.Addr
		want    bool
	}{
		{"hosted ID", hosted, true},
		{"explicit loopback", local, true},
		{"embedded external relay", custom, false},
		{"mixed ID and endpoint", mixed, false},
		{"client-selected region", auto, false},
	} {
		t.Run(trial.name, func(t *testing.T) {
			cfg.Address = trial.address
			c, err := NewCompanion(cfg)
			if c != nil {
				c.Close()
			}
			if (err == nil) != trial.want {
				t.Fatal("unexpected relay policy decision")
			}
		})
	}
	cfg.Address = hosted
	cfg.Gateway = NewIdentity(true).Node.Public()
	if c, err := NewCompanion(cfg); err == nil {
		c.Close()
		t.Fatal("hosted handoff bypassed the gateway key pin")
	}
	cfg.Gateway = id.Node.Public()
	cfg.Contributor, cfg.LocalIngress = "", true
	if c, err := NewCompanion(cfg); err == nil {
		c.Close()
		t.Fatal("legacy local ingress accepted a hosted handoff")
	}
}
