package metal3

import (
	"path/filepath"
	"testing"
)

func TestImageSigningSignsAndVerifiesWithPersistentEd25519Key(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_SIGNING_KEY_PATH", filepath.Join(dir, "signing-key.json"))
	t.Setenv("METAL3_SIGNATURES_PATH", filepath.Join(dir, "signatures.json"))

	digest := "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	signature, err := SignImageArtifact(ImageSignRequest{
		ArtifactID: "img-ubuntu-24",
		Name:       "ubuntu-24.04-metal3.qcow2",
		SHA256:     digest,
	})
	if err != nil {
		t.Fatalf("sign image: %v", err)
	}
	if signature.Algorithm != "Ed25519" || signature.Signature == "" {
		t.Fatalf("unexpected signature: %+v", signature)
	}
	if signature.SHA256 != "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" {
		t.Fatalf("digest was not normalized: %s", signature.SHA256)
	}

	verified, err := VerifyImageArtifact(ImageVerifyRequest{
		ArtifactID: signature.ArtifactID,
		Name:       signature.Name,
		SHA256:     signature.SHA256,
		Signature:  signature.Signature,
	})
	if err != nil {
		t.Fatalf("verify image: %v", err)
	}
	if verified["valid"] != true {
		t.Fatalf("expected valid signature, got %v", verified)
	}

	tampered, err := VerifyImageArtifact(ImageVerifyRequest{
		ArtifactID: signature.ArtifactID,
		Name:       "tampered.qcow2",
		SHA256:     signature.SHA256,
		Signature:  signature.Signature,
	})
	if err != nil {
		t.Fatalf("verify tampered image: %v", err)
	}
	if tampered["valid"] != false {
		t.Fatalf("tampered artifact must fail verification: %v", tampered)
	}

	root, err := ImageTrustRoot()
	if err != nil {
		t.Fatalf("trust root: %v", err)
	}
	if root["key_id"] != signature.KeyID {
		t.Fatalf("trust root key changed: %v", root)
	}
	stored, err := ListImageSignatures()
	if err != nil || len(stored) != 1 {
		t.Fatalf("signature was not persisted: %v %v", stored, err)
	}

	// Signing the same artifact and digest again must be idempotent.
	if _, err := SignImageArtifact(ImageSignRequest{ArtifactID: signature.ArtifactID, Name: signature.Name, SHA256: signature.SHA256}); err != nil {
		t.Fatalf("re-sign image: %v", err)
	}
	stored, _ = ListImageSignatures()
	if len(stored) != 1 {
		t.Fatalf("duplicate signature should be replaced, got %d", len(stored))
	}
}

func TestImageSigningRejectsMalformedDigest(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_SIGNING_KEY_PATH", filepath.Join(dir, "signing-key.json"))
	t.Setenv("METAL3_SIGNATURES_PATH", filepath.Join(dir, "signatures.json"))
	if _, err := SignImageArtifact(ImageSignRequest{ArtifactID: "bad", Name: "bad.iso", SHA256: "xyz"}); err == nil {
		t.Fatalf("expected malformed digest to be rejected")
	}
}
