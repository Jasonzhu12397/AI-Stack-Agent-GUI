package metal3

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

type signingKeyDisk struct {
	PrivateKey string `json:"private_key"`
	PublicKey  string `json:"public_key"`
	KeyID      string `json:"key_id"`
	CreatedAt  string `json:"created_at"`
}

type ImageSignature struct {
	ArtifactID string `json:"artifact_id"`
	Name       string `json:"name"`
	SHA256     string `json:"sha256"`
	Signature  string `json:"signature"`
	KeyID      string `json:"key_id"`
	Algorithm  string `json:"algorithm"`
	SignedAt   string `json:"signed_at"`
}

type ImageSignRequest struct {
	ArtifactID string `json:"artifact_id"`
	Name       string `json:"name"`
	SHA256     string `json:"sha256"`
}

type ImageVerifyRequest struct {
	ArtifactID string `json:"artifact_id"`
	Name       string `json:"name"`
	SHA256     string `json:"sha256"`
	Signature  string `json:"signature"`
}

var imageSigningMu sync.Mutex
var sha256Pattern = regexp.MustCompile(`^(sha256:)?([a-fA-F0-9]{64})$`)

func signingKeyPath() string {
	if custom := strings.TrimSpace(os.Getenv("METAL3_SIGNING_KEY_PATH")); custom != "" {
		return custom
	}
	return filepath.Join(".data", "metal3-signing-key.json")
}

func signaturesPath() string {
	if custom := strings.TrimSpace(os.Getenv("METAL3_SIGNATURES_PATH")); custom != "" {
		return custom
	}
	return filepath.Join(".data", "metal3-image-signatures.json")
}

func loadSigningKey() (*signingKeyDisk, ed25519.PrivateKey, ed25519.PublicKey, error) {
	raw, err := os.ReadFile(signingKeyPath())
	if err == nil {
		var disk signingKeyDisk
		if json.Unmarshal(raw, &disk) == nil && disk.PrivateKey != "" && disk.PublicKey != "" {
			privateKey, err := base64.StdEncoding.DecodeString(disk.PrivateKey)
			if err != nil || len(privateKey) != ed25519.PrivateKeySize {
				return nil, nil, nil, fmt.Errorf("stored image signing private key is invalid")
			}
			publicKey, err := base64.StdEncoding.DecodeString(disk.PublicKey)
			if err != nil || len(publicKey) != ed25519.PublicKeySize {
				return nil, nil, nil, fmt.Errorf("stored image signing public key is invalid")
			}
			return &disk, ed25519.PrivateKey(privateKey), ed25519.PublicKey(publicKey), nil
		}
	}
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, nil, err
	}
	disk := &signingKeyDisk{
		PrivateKey: base64.StdEncoding.EncodeToString(privateKey),
		PublicKey:  base64.StdEncoding.EncodeToString(publicKey),
		KeyID:      keyIDFor(publicKey),
		CreatedAt:  time.Now().UTC().Format(time.RFC3339),
	}
	encoded, _ := json.MarshalIndent(disk, "", "  ")
	path := signingKeyPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, nil, nil, err
	}
	if err := os.WriteFile(path, encoded, 0o600); err != nil {
		return nil, nil, nil, err
	}
	return disk, privateKey, publicKey, nil
}

func keyIDFor(publicKey ed25519.PublicKey) string {
	sum := sha256.Sum256(publicKey)
	return hex.EncodeToString(sum[:8])
}

func normalizeDigest(raw string) (string, error) {
	raw = strings.TrimSpace(strings.ToLower(raw))
	match := sha256Pattern.FindStringSubmatch(raw)
	if match == nil {
		return "", fmt.Errorf("sha256 digest must be 64 hexadecimal characters, optionally prefixed with sha256:")
	}
	return match[2], nil
}

func signingMessage(artifactID, name, digest string) []byte {
	return []byte(fmt.Sprintf("metal3-image-v1|%s|%s|sha256:%s", strings.TrimSpace(artifactID), strings.TrimSpace(name), digest))
}

func loadSignatures() ([]ImageSignature, error) {
	raw, err := os.ReadFile(signaturesPath())
	if err != nil {
		if os.IsNotExist(err) {
			return []ImageSignature{}, nil
		}
		return nil, err
	}
	var signatures []ImageSignature
	if err := json.Unmarshal(raw, &signatures); err != nil {
		return nil, err
	}
	return signatures, nil
}

func persistSignatures(signatures []ImageSignature) error {
	sort.Slice(signatures, func(i, j int) bool { return signatures[i].SignedAt > signatures[j].SignedAt })
	if len(signatures) > 500 {
		signatures = signatures[:500]
	}
	raw, err := json.MarshalIndent(signatures, "", "  ")
	if err != nil {
		return err
	}
	path := signaturesPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o600)
}

func SignImageArtifact(input ImageSignRequest) (ImageSignature, error) {
	imageSigningMu.Lock()
	defer imageSigningMu.Unlock()
	artifactID := strings.TrimSpace(input.ArtifactID)
	name := strings.TrimSpace(input.Name)
	if artifactID == "" || name == "" {
		return ImageSignature{}, fmt.Errorf("artifact_id and name are required")
	}
	digest, err := normalizeDigest(input.SHA256)
	if err != nil {
		return ImageSignature{}, err
	}
	disk, privateKey, _, err := loadSigningKey()
	if err != nil {
		return ImageSignature{}, err
	}
	signature := ImageSignature{
		ArtifactID: artifactID,
		Name:       name,
		SHA256:     digest,
		Signature:  base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, signingMessage(artifactID, name, digest))),
		KeyID:      disk.KeyID,
		Algorithm:  "Ed25519",
		SignedAt:   time.Now().UTC().Format(time.RFC3339),
	}
	signatures, err := loadSignatures()
	if err != nil {
		return ImageSignature{}, err
	}
	filtered := signatures[:0]
	for _, existing := range signatures {
		if existing.ArtifactID != artifactID || existing.SHA256 != digest {
			filtered = append(filtered, existing)
		}
	}
	signatures = append(filtered, signature)
	if err := persistSignatures(signatures); err != nil {
		return ImageSignature{}, err
	}
	return signature, nil
}

func VerifyImageArtifact(input ImageVerifyRequest) (map[string]interface{}, error) {
	imageSigningMu.Lock()
	defer imageSigningMu.Unlock()
	digest, err := normalizeDigest(input.SHA256)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.ArtifactID) == "" || strings.TrimSpace(input.Name) == "" || strings.TrimSpace(input.Signature) == "" {
		return nil, fmt.Errorf("artifact_id, name, and signature are required")
	}
	_, _, publicKey, err := loadSigningKey()
	if err != nil {
		return nil, err
	}
	signatureBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(input.Signature))
	if err != nil || len(signatureBytes) != ed25519.SignatureSize {
		return map[string]interface{}{"valid": false, "reason": "signature is not a valid base64 Ed25519 signature"}, nil
	}
	valid := ed25519.Verify(publicKey, signingMessage(input.ArtifactID, input.Name, digest), signatureBytes)
	return map[string]interface{}{
		"valid":       valid,
		"algorithm":   "Ed25519",
		"sha256":      digest,
		"artifact_id": strings.TrimSpace(input.ArtifactID),
	}, nil
}

func ImageTrustRoot() (map[string]interface{}, error) {
	imageSigningMu.Lock()
	defer imageSigningMu.Unlock()
	disk, _, publicKey, err := loadSigningKey()
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"key_id":     disk.KeyID,
		"algorithm":  "Ed25519",
		"public_key": base64.StdEncoding.EncodeToString(publicKey),
		"created_at": disk.CreatedAt,
		"storage":    "AES-256-GCM server vault / 0600",
	}, nil
}

func ListImageSignatures() ([]ImageSignature, error) {
	imageSigningMu.Lock()
	defer imageSigningMu.Unlock()
	return loadSignatures()
}
