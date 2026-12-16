package metal3

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// ironicEnrollment is the authoritative Ironic identity returned when a
// BareMetalHost is created or adopted. It is safe to persist: credentials never
// leave the Ironic driver_info payload.
type ironicEnrollment struct {
	UUID           string
	Driver         string
	ProvisionState string
}

type bmcEnrollmentOptions struct {
	Username string
	Password string
	VerifyCA *bool
	BootMode string
}

func ironicDriverForAddress(bmcAddress string, opts bmcEnrollmentOptions) (string, map[string]interface{}, error) {
	origin, systemPath, err := normalizeRedfishAddress(bmcAddress)
	if err != nil {
		return "", nil, err
	}
	username := strings.TrimSpace(opts.Username)
	password := strings.TrimSpace(opts.Password)
	if username == "" {
		username = strings.TrimSpace(os.Getenv("METAL3_BMC_USERNAME"))
	}
	if password == "" {
		password = strings.TrimSpace(os.Getenv("METAL3_BMC_PASSWORD"))
	}
	if username == "" || password == "" {
		return "", nil, fmt.Errorf("BMC credentials are not configured. Provide bmc_username/bmc_password for this host or set METAL3_BMC_USERNAME and METAL3_BMC_PASSWORD")
	}
	insecure := true
	if opts.VerifyCA != nil {
		insecure = !*opts.VerifyCA
	} else {
		switch strings.ToLower(strings.TrimSpace(os.Getenv("METAL3_BMC_TLS_INSECURE"))) {
		case "0", "false", "no", "off":
			insecure = false
		}
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(bmcAddress)), "ipmi") {
		host := strings.TrimPrefix(origin, "https://")
		host = strings.TrimPrefix(host, "http://")
		return "ipmi", map[string]interface{}{
			"ipmi_address":  host,
			"ipmi_username": username,
			"ipmi_password": password,
		}, nil
	}
	if systemPath == "" {
		systemPath = "/redfish/v1/Systems/System.Embedded.1"
	}
	driverInfo := map[string]interface{}{
		"redfish_address":   origin,
		"redfish_system_id": systemPath,
		"redfish_username":  username,
		"redfish_password":  password,
		"redfish_verify_ca": !insecure,
	}
	if strings.TrimSpace(opts.BootMode) != "" {
		driverInfo["boot_mode"] = strings.TrimSpace(opts.BootMode)
	}
	return "redfish", driverInfo, nil
}

func ironicEnsureNode(name, bmcAddress string, cores, ramGB int, bootMAC string, opts bmcEnrollmentOptions) (*ironicEnrollment, error) {
	client, err := newIronicClient()
	if err != nil {
		return nil, err
	}
	if node, err := client.findNode(name, bmcAddress); err == nil {
		uuid, _ := node["uuid"].(string)
		driver, _ := node["driver"].(string)
		state, _ := node["provision_state"].(string)
		if uuid != "" {
			// Updating credentials on an enrolled node must reach Ironic; otherwise
			// a rotated BMC password would silently keep the stale driver_info.
			if opts.Username != "" || opts.Password != "" {
				_, driverInfo, infoErr := ironicDriverForAddress(bmcAddress, opts)
				if infoErr != nil {
					return nil, infoErr
				}
				if _, _, patchErr := client.request(http.MethodPatch, "/nodes/"+url.PathEscape(uuid), map[string]interface{}{"driver_info": driverInfo}); patchErr != nil {
					return nil, fmt.Errorf("update Ironic node credentials: %w", patchErr)
				}
			}
			return &ironicEnrollment{UUID: uuid, Driver: driver, ProvisionState: state}, nil
		}
	}

	driver, driverInfo, err := ironicDriverForAddress(bmcAddress, opts)
	if err != nil {
		return nil, err
	}
	properties := map[string]interface{}{}
	if cores > 0 {
		properties["cpus"] = cores
	}
	if ramGB > 0 {
		properties["memory_mb"] = ramGB * 1024
	}
	payload := map[string]interface{}{
		"name":        name,
		"driver":      driver,
		"driver_info": driverInfo,
		"properties":  properties,
		"extra":       map[string]interface{}{"boot_mac": strings.ToLower(strings.TrimSpace(bootMAC))},
	}
	status, body, err := client.request(http.MethodPost, "/nodes", payload)
	if err != nil {
		if status == http.StatusConflict {
			node, findErr := client.findNode(name, bmcAddress)
			if findErr == nil {
				uuid, _ := node["uuid"].(string)
				nodeDriver, _ := node["driver"].(string)
				state, _ := node["provision_state"].(string)
				if uuid != "" {
					return &ironicEnrollment{UUID: uuid, Driver: nodeDriver, ProvisionState: state}, nil
				}
			}
		}
		return nil, err
	}
	uuid, _ := body["uuid"].(string)
	if uuid == "" {
		return nil, fmt.Errorf("Ironic enrolled node %q without returning a uuid", name)
	}
	state, _ := body["provision_state"].(string)
	if state == "" {
		state = "enroll"
	}
	return &ironicEnrollment{UUID: uuid, Driver: driver, ProvisionState: state}, nil
}

func ironicDeleteNode(name, bmcAddress string) error {
	client, err := newIronicClient()
	if err != nil {
		return err
	}
	node, err := client.findNode(name, bmcAddress)
	if err != nil {
		return err
	}
	uuid, _ := node["uuid"].(string)
	if uuid == "" {
		return fmt.Errorf("Ironic node for %q has no uuid", name)
	}
	_, _, err = client.request(http.MethodDelete, "/nodes/"+url.PathEscape(uuid)+"?os_remove=true", nil)
	return err
}

func bmcProtocolLabel(driver string) string {
	switch strings.ToLower(strings.TrimSpace(driver)) {
	case "ipmi":
		return "IPMI"
	case "redfish", "idrac", "ilo5", "ilo":
		return "Redfish"
	default:
		return driver
	}
}
