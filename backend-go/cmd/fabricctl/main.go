// Command fabricctl is the CLI surface for the same Network Fabric desired
// state that the GUI edits and pushes. It renders iBGP configs from a topology
// file, stores them as the desired state, applies them over verified SSH and
// reconciles drift. It never invents a successful result: missing credentials,
// unsupported vendors, failed verification and failed rollback all exit non-zero.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabric"
	fabricexec "github.com/enterprise/ai-agent-studio-backend-go/pkg/fabric/exec"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabriccfg"
)

type topologyDevice struct {
	ID          string `json:"id"`
	Role        string `json:"role"`
	Host        string `json:"host,omitempty"`
	Port        int    `json:"port,omitempty"`
	Vendor      string `json:"vendor,omitempty"`
	Username    string `json:"username,omitempty"`
	HostKeyFile string `json:"host_key_file,omitempty"`
}

type topologyFile struct {
	FabricASN int              `json:"fabric_asn"`
	Devices   []topologyDevice `json:"devices"`
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "render":
		err = runRender(os.Args[2:])
	case "apply", "sync":
		err = runApply(os.Args[2:])
	case "l2":
		err = runL2(os.Args[2:])
	case "desired":
		err = runDesired(os.Args[2:])
	case "reconcile":
		err = runReconcile(os.Args[2:])
	case "help", "-h", "--help":
		usage()
		return
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "fabricctl:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `fabricctl - Network Fabric desired-state CLI (same contract as GUI)

Usage:
  fabricctl render    -f topology.json [-out dir]
  fabricctl apply     -f topology.json [--dry-run] [--no-save] [--verify=true] [--rollback=true]
  fabricctl l2 render -f l2.json [-out dir]
  fabricctl l2 apply  -f l2.json [--dry-run] [--no-save] [--verify=true] [--rollback=true]
  fabricctl desired   list [-store path]
  fabricctl desired   show <device_id> [-store path]
  fabricctl reconcile [--device id] [--dry-run] [-store path]

Topology file:
  {
    "fabric_asn": 65000,
    "devices": [
      {"id":"spine-1","role":"spine","host":"10.20.0.1","vendor":"h3c"},
      {"id":"leaf-1","role":"leaf","host":"10.20.0.2","vendor":"huawei"},
      {"id":"border-1","role":"border_leaf","host":"10.20.0.3","vendor":"zte"}
    ]
  }

L2 file:
  {
    "vlans": [{"id":100,"name":"pxe","vni":10100,"flood_vteps":["10.255.0.2","10.255.0.3"]},{"id":200,"name":"workload","vni":10200,"flood_vteps":["10.255.0.2","10.255.0.3"]}],
    "devices": [{"id":"leaf-1","role":"leaf","vendor":"huawei","loopback_ip":"10.255.0.2","host":"10.20.0.2","ports":[
      {"name":"Ethernet1","mode":"access","vlan":100},
      {"name":"Ethernet2","mode":"trunk","vlans":[100,200]}
    ]}]
  }
The L2 section is merged into the existing iBGP desired config; it never overwrites it.

SSH credentials are never read from the topology file. Use:
  SWITCH_SSH_USERNAME, SWITCH_SSH_PASSWORD, SWITCH_SSH_KNOWN_HOSTS,
  SWITCH_SSH_VENDOR, SWITCH_SSH_READ_CONFIG_COMMAND
Per-device overrides:
  SWITCH_<UPPER_ID>_HOST/_PORT/_VENDOR/_USERNAME/_PASSWORD/_HOST_KEY_FILE
Desired state:
  FABRIC_DATABASE_URL or DATABASE_URL (PostgreSQL), otherwise -store JSON.
`)
}

func loadTopology(path string) (*topologyFile, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("-f topology.json is required")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read topology: %w", err)
	}
	var topo topologyFile
	if err := json.Unmarshal(raw, &topo); err != nil {
		return nil, fmt.Errorf("decode topology: %w", err)
	}
	if len(topo.Devices) == 0 {
		return nil, fmt.Errorf("topology requires at least one device")
	}
	return &topo, nil
}

func renderTopology(topo *topologyFile) (*fabric.OnboardResult, error) {
	devices := make([]fabric.OnboardDevice, 0, len(topo.Devices))
	for _, d := range topo.Devices {
		devices = append(devices, fabric.OnboardDevice{ID: d.ID, Role: d.Role})
	}
	return fabric.AutoProvisionIBGP(topo.FabricASN, devices)
}

func runRender(args []string) error {
	fs := flag.NewFlagSet("render", flag.ExitOnError)
	file := fs.String("f", "", "topology JSON file")
	out := fs.String("out", "", "write one <device>.cfg file per switch into this directory")
	asJSON := fs.Bool("json", false, "print the full onboarding result as JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	topo, err := loadTopology(*file)
	if err != nil {
		return err
	}
	result, err := renderTopology(topo)
	if err != nil {
		return err
	}
	if *out != "" {
		if err := os.MkdirAll(*out, 0o755); err != nil {
			return err
		}
		ids := make([]string, 0, len(result.Configs))
		for id := range result.Configs {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			path := filepath.Join(*out, id+".cfg")
			if err := os.WriteFile(path, []byte(result.Configs[id]), 0o600); err != nil {
				return err
			}
			fmt.Printf("wrote %s\n", path)
		}
	}
	if *asJSON {
		encoded, _ := json.MarshalIndent(result, "", "  ")
		fmt.Println(string(encoded))
		return nil
	}
	if *out == "" {
		ids := make([]string, 0, len(result.Configs))
		for id := range result.Configs {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			fmt.Printf("--- %s ---\n%s\n", id, result.Configs[id])
		}
	}
	return nil
}

func envValue(id, suffix string) string {
	key := "SWITCH_" + strings.ToUpper(strings.NewReplacer("-", "_", ".", "_").Replace(id)) + "_" + suffix
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return strings.TrimSpace(os.Getenv("SWITCH_SSH_" + suffix))
}

func resolveTarget(d topologyDevice) fabricexec.SwitchTarget {
	host := strings.TrimSpace(d.Host)
	if host == "" {
		host = envValue(d.ID, "HOST")
	}
	vendor := strings.TrimSpace(d.Vendor)
	if vendor == "" {
		vendor = envValue(d.ID, "VENDOR")
	}
	username := strings.TrimSpace(d.Username)
	if username == "" {
		username = envValue(d.ID, "USERNAME")
	}
	hostKey := strings.TrimSpace(d.HostKeyFile)
	if hostKey == "" {
		hostKey = envValue(d.ID, "HOST_KEY_FILE")
	}
	insecure := strings.TrimSpace(os.Getenv("SWITCH_INSECURE_IGNORE_HOST_KEY")) == "true" &&
		strings.TrimSpace(os.Getenv("SWITCH_ALLOW_INSECURE_HOST_KEY")) == "true"
	return fabricexec.SwitchTarget{
		DeviceID: d.ID, Host: host, Port: d.Port, Vendor: vendor,
		Username: username, Password: envValue(d.ID, "PASSWORD"),
		HostKeyFile: hostKey, Insecure: insecure,
	}
}

func openStore(path string) (*fabriccfg.Store, error) {
	return fabriccfg.NewStore(path)
}

func desiredRecord(d topologyDevice, cfg string) fabriccfg.DesiredConfig {
	target := resolveTarget(d)
	return fabriccfg.DesiredConfig{
		DeviceID: d.ID, Host: target.Host, Port: target.Port, Vendor: target.Vendor,
		Username: target.Username, HostKeyFile: target.HostKeyFile, Insecure: target.Insecure,
		Config: cfg,
	}
}

func saveDesired(store *fabriccfg.Store, topo *topologyFile, result *fabric.OnboardResult) error {
	byID := map[string]topologyDevice{}
	for _, d := range topo.Devices {
		byID[d.ID] = d
	}
	for id, cfg := range result.Configs {
		d, ok := byID[id]
		if !ok {
			return fmt.Errorf("generated config for unknown device %s", id)
		}
		if _, err := store.Save(desiredRecord(d, cfg)); err != nil {
			return fmt.Errorf("save desired config for %s: %w", id, err)
		}
	}
	return nil
}

type applyOutcome struct {
	DeviceID string `json:"device_id"`
	Status   string `json:"status"`
	Error    string `json:"error,omitempty"`
	Output   string `json:"output,omitempty"`
}

func runApply(args []string) error {
	fs := flag.NewFlagSet("apply", flag.ExitOnError)
	file := fs.String("f", "", "topology JSON file")
	dryRun := fs.Bool("dry-run", false, "render and show commands without connecting")
	noSave := fs.Bool("no-save", false, "do not update the desired-state store")
	verify := fs.Bool("verify", true, "read running-config after apply")
	rollback := fs.Bool("rollback", true, "restore the pre-change config when apply or verify fails")
	storePath := fs.String("store", "", "desired-state JSON path when no PostgreSQL URL is configured")
	if err := fs.Parse(args); err != nil {
		return err
	}
	topo, err := loadTopology(*file)
	if err != nil {
		return err
	}
	result, err := renderTopology(topo)
	if err != nil {
		return err
	}
	store, err := openStore(*storePath)
	if err != nil {
		return err
	}
	defer store.Close()
	if !*noSave {
		if err := saveDesired(store, topo, result); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "desired state saved")
	}
	byID := map[string]topologyDevice{}
	for _, d := range topo.Devices {
		byID[d.ID] = d
	}
	outcomes, failed := applySwitchConfigs(result.Configs, byID, store, *dryRun, *verify, *rollback)
	encoded, _ := json.MarshalIndent(outcomes, "", "  ")
	fmt.Println(string(encoded))
	if failed {
		return fmt.Errorf("one or more switches failed")
	}
	return nil
}

func applySwitchConfigs(configs map[string]string, byID map[string]topologyDevice, store *fabriccfg.Store, dryRun, verify, rollback bool) ([]applyOutcome, bool) {
	ids := make([]string, 0, len(configs))
	for id := range configs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	outcomes := make([]applyOutcome, 0, len(ids))
	failed := false
	for _, id := range ids {
		d, ok := byID[id]
		if !ok {
			continue
		}
		target := resolveTarget(d)
		outcome := applyOutcome{DeviceID: id}
		previous := ""
		if rollback && !dryRun {
			readCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			var err error
			previous, err = fabricexec.ReadRunningConfig(readCtx, target)
			cancel()
			if err != nil {
				outcome.Status = "BACKUP_FAILED"
				outcome.Error = err.Error()
				outcomes = append(outcomes, outcome)
				failed = true
				continue
			}
		}
		applyCtx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		var res fabricexec.SwitchApplyResult
		if dryRun || !verify {
			res = fabricexec.ApplyConfig(applyCtx, target, configs[id], dryRun)
		} else {
			res = fabricexec.ApplyAndVerify(applyCtx, target, configs[id], false)
		}
		cancel()
		outcome.Status = res.Status
		outcome.Error = res.Error
		outcome.Output = res.Output
		if res.Status != "APPLIED" && res.Status != "VERIFIED" && res.Status != "DRY_RUN" {
			failed = true
			if rollback && !dryRun && previous != "" {
				rbCtx, rbCancel := context.WithTimeout(context.Background(), 60*time.Second)
				rbStatus, rbErr := fabricexec.RollbackConfig(rbCtx, target, previous)
				rbCancel()
				if rbErr == nil {
					outcome.Status = "ROLLED_BACK"
					outcome.Error = strings.TrimSpace(outcome.Error + "; restored previous config (" + rbStatus + ")")
				} else {
					outcome.Status = "ROLLBACK_FAILED"
					outcome.Error = strings.TrimSpace(outcome.Error + "; rollback failed: " + rbErr.Error())
				}
			}
		}
		_ = store.UpdateStatus(id, outcome.Status, outcome.Error)
		outcomes = append(outcomes, outcome)
	}
	return outcomes, failed
}

type l2Device struct {
	ID          string          `json:"id"`
	Role        string          `json:"role,omitempty"`
	LoopbackIP  string          `json:"loopback_ip,omitempty"`
	Host        string          `json:"host,omitempty"`
	Port        int             `json:"port,omitempty"`
	Vendor      string          `json:"vendor,omitempty"`
	Username    string          `json:"username,omitempty"`
	HostKeyFile string          `json:"host_key_file,omitempty"`
	Ports       []fabric.L2Port `json:"ports"`
}

type l2File struct {
	VLANS   []fabric.L2VLAN `json:"vlans,omitempty"`
	Devices []l2Device      `json:"devices"`
}

func loadL2(path string) (*l2File, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("-f l2.json is required")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read L2 topology: %w", err)
	}
	var file l2File
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, fmt.Errorf("decode L2 topology: %w", err)
	}
	return &file, nil
}

func renderL2File(file *l2File) (*fabric.L2FabricResult, error) {
	devices := make([]fabric.L2Device, 0, len(file.Devices))
	for _, d := range file.Devices {
		devices = append(devices, fabric.L2Device{ID: d.ID, Role: d.Role, Vendor: d.Vendor, LoopbackIP: d.LoopbackIP, Ports: d.Ports})
	}
	return fabric.RenderL2Fabric(fabric.L2FabricRequest{VLANS: file.VLANS, Devices: devices})
}

func runL2(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("l2 requires render|apply")
	}
	sub := args[0]
	fs := flag.NewFlagSet("l2", flag.ExitOnError)
	filePath := fs.String("f", "", "L2 topology JSON file")
	out := fs.String("out", "", "write one <device>.l2.cfg per switch into this directory")
	asJSON := fs.Bool("json", false, "print the render result as JSON")
	dryRun := fs.Bool("dry-run", false, "render and show commands without connecting")
	noSave := fs.Bool("no-save", false, "do not update the desired-state store")
	verify := fs.Bool("verify", true, "read running-config after apply")
	rollback := fs.Bool("rollback", true, "restore the pre-change config when apply or verify fails")
	storePath := fs.String("store", "", "desired-state JSON path when no PostgreSQL URL is configured")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	file, err := loadL2(*filePath)
	if err != nil {
		return err
	}
	result, err := renderL2File(file)
	if err != nil {
		return err
	}
	switch sub {
	case "render":
		if *out != "" {
			if err := os.MkdirAll(*out, 0o755); err != nil {
				return err
			}
			ids := make([]string, 0, len(result.Configs))
			for id := range result.Configs {
				ids = append(ids, id)
			}
			sort.Strings(ids)
			for _, id := range ids {
				path := filepath.Join(*out, id+".l2.cfg")
				if err := os.WriteFile(path, []byte(result.Configs[id]), 0o600); err != nil {
					return err
				}
				fmt.Printf("wrote %s\n", path)
			}
		}
		if *asJSON {
			encoded, _ := json.MarshalIndent(result, "", "  ")
			fmt.Println(string(encoded))
		} else if *out == "" {
			for _, id := range sortedConfigIDs(result.Configs) {
				fmt.Printf("--- %s ---\n%s\n", id, result.Configs[id])
			}
		}
		return nil
	case "apply":
		store, err := openStore(*storePath)
		if err != nil {
			return err
		}
		defer store.Close()
		byID := map[string]topologyDevice{}
		for _, d := range file.Devices {
			byID[d.ID] = topologyDevice{
				ID: d.ID, Host: d.Host, Port: d.Port, Vendor: d.Vendor,
				Username: d.Username, HostKeyFile: d.HostKeyFile,
			}
		}
		if !*noSave {
			existing := map[string]string{}
			if records, err := store.List(); err == nil {
				for _, record := range records {
					existing[record.DeviceID] = record.Config
				}
			}
			for id, l2Config := range result.Configs {
				d := byID[id]
				merged := fabric.MergeL2Section(existing[id], l2Config)
				if _, err := store.Save(desiredRecord(d, merged)); err != nil {
					return fmt.Errorf("save L2 desired config for %s: %w", id, err)
				}
			}
			fmt.Fprintln(os.Stderr, "L2 desired state saved (iBGP sections preserved)")
		}
		outcomes, failed := applySwitchConfigs(result.Configs, byID, store, *dryRun, *verify, *rollback)
		encoded, _ := json.MarshalIndent(outcomes, "", "  ")
		fmt.Println(string(encoded))
		if failed {
			return fmt.Errorf("one or more switches failed")
		}
		return nil
	default:
		return fmt.Errorf("unknown l2 subcommand %q", sub)
	}
}

func sortedConfigIDs(configs map[string]string) []string {
	ids := make([]string, 0, len(configs))
	for id := range configs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func runDesired(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("desired requires list|show")
	}
	sub := args[0]
	fs := flag.NewFlagSet("desired", flag.ExitOnError)
	storePath := fs.String("store", "", "desired-state JSON path when no PostgreSQL URL is configured")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	store, err := openStore(*storePath)
	if err != nil {
		return err
	}
	defer store.Close()
	switch sub {
	case "list":
		records, err := store.List()
		if err != nil {
			return err
		}
		encoded, _ := json.MarshalIndent(records, "", "  ")
		fmt.Println(string(encoded))
		return nil
	case "show":
		rest := fs.Args()
		if len(rest) == 0 {
			return fmt.Errorf("desired show requires a device_id")
		}
		records, err := store.List()
		if err != nil {
			return err
		}
		for _, record := range records {
			if record.DeviceID == rest[0] {
				encoded, _ := json.MarshalIndent(record, "", "  ")
				fmt.Println(string(encoded))
				return nil
			}
		}
		return fmt.Errorf("device %s has no desired config", rest[0])
	default:
		return fmt.Errorf("unknown desired subcommand %q", sub)
	}
}

func runReconcile(args []string) error {
	fs := flag.NewFlagSet("reconcile", flag.ExitOnError)
	device := fs.String("device", "", "only reconcile this device")
	dryRun := fs.Bool("dry-run", false, "report drift without applying")
	storePath := fs.String("store", "", "desired-state JSON path when no PostgreSQL URL is configured")
	if err := fs.Parse(args); err != nil {
		return err
	}
	store, err := openStore(*storePath)
	if err != nil {
		return err
	}
	defer store.Close()
	records, err := store.List()
	if err != nil {
		return err
	}
	type outcome struct {
		DeviceID string   `json:"device_id"`
		Status   string   `json:"status"`
		Missing  []string `json:"missing,omitempty"`
		Error    string   `json:"error,omitempty"`
	}
	var outcomes []outcome
	failed := false
	for _, record := range records {
		if *device != "" && record.DeviceID != *device {
			continue
		}
		out := outcome{DeviceID: record.DeviceID}
		leaseID, acquired, err := store.AcquireLease(record.DeviceID, 2*time.Minute)
		if err != nil || !acquired {
			out.Status = "LEASE_HELD"
			if err != nil {
				out.Status = "LEASE_ERROR"
				out.Error = err.Error()
			}
			outcomes = append(outcomes, out)
			continue
		}
		target := fabricexec.SwitchTarget{
			DeviceID: record.DeviceID, Host: record.Host, Port: record.Port, Vendor: record.Vendor,
			Username: record.Username, Password: envValue(record.DeviceID, "PASSWORD"),
			HostKeyFile: record.HostKeyFile, Insecure: record.Insecure,
		}
		func() {
			defer store.ReleaseLease(record.DeviceID, leaseID)
			readCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			actual, err := fabricexec.ReadRunningConfig(readCtx, target)
			cancel()
			if err != nil {
				out.Status = "READ_FAILED"
				out.Error = err.Error()
				failed = true
				return
			}
			matched, missing := fabricexec.CompareRunningConfig(actual, record.Config)
			out.Missing = missing
			if matched {
				out.Status = "IN_SYNC"
				return
			}
			if *dryRun {
				out.Status = "DRIFT_DETECTED"
				return
			}
			applyCtx, applyCancel := context.WithTimeout(context.Background(), 60*time.Second)
			res := fabricexec.ApplyAndVerify(applyCtx, target, record.Config, false)
			applyCancel()
			if res.Status == "VERIFIED" {
				out.Status = "SYNCED"
				return
			}
			out.Status = "DRIFT_SYNC_FAILED"
			out.Error = res.Error
			failed = true
			rbCtx, rbCancel := context.WithTimeout(context.Background(), 60*time.Second)
			rbStatus, rbErr := fabricexec.RollbackConfig(rbCtx, target, actual)
			rbCancel()
			if rbErr == nil {
				out.Error = strings.TrimSpace(out.Error + "; restored previous config (" + rbStatus + ")")
			} else {
				out.Error = strings.TrimSpace(out.Error + "; rollback failed: " + rbErr.Error())
			}
		}()
		_ = store.UpdateStatus(record.DeviceID, out.Status, out.Error)
		outcomes = append(outcomes, out)
	}
	encoded, _ := json.MarshalIndent(outcomes, "", "  ")
	fmt.Println(string(encoded))
	if failed {
		return fmt.Errorf("one or more switches failed to reconcile")
	}
	return nil
}
