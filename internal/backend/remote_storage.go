package backend

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"runtime"

	"ttjl/work/internal/appinfo"

	"github.com/egoist/mygo"
)

// Credential Manager limits one secret to 2560 bytes. Keep a device-only key
// there and store the device seed, grants and relay token in one atomic AEAD
// envelope. Neither the UI nor logs ever receive long-lived credentials.
const remoteKey = "work.remote.key.v1"

// The original service identifies the Keychain item, and the account name
// is authenticated with the file. Keep both for an existing profile.
func remoteCredential(path string, dev bool) (service, account string) {
	if filepath.Base(filepath.Dir(path)) != appinfo.LegacyIdentifier {
		return "", remoteKey // MyGo uses the current bundle identifier.
	}
	service = appinfo.LegacyIdentifier
	if dev {
		service += ".dev"
	}
	return service, "chat.remote.key.v1"
}

type remoteStore struct {
	path       string
	aead       cipher.AEAD
	createOnly bool
}

func (s *remoteStore) Load() ([]byte, error) {
	if s.path == "" {
		return nil, errors.New("无法访问应用配置目录")
	}
	raw, err := os.ReadFile(s.path)
	first := errors.Is(err, os.ErrNotExist)
	if err != nil && !first {
		return nil, err
	}
	service, account := remoteCredential(s.path, mygo.IsDev())
	secrets := mygo.Secrets.Service(service)
	key, err := secrets.Get(account)
	if errors.Is(err, mygo.ErrSecretNotFound) && first {
		key = make([]byte, 32)
		rand.Read(key)
		err = secrets.Set(account, key, mygo.SecretOptions{ThisDeviceOnly: true})
		// Ad-hoc macOS builds lack an access group for the data protection
		// keychain. Use the login Keychain there. Never write the key to disk.
		if runtime.GOOS == "darwin" && errors.Is(err, errors.ErrUnsupported) {
			err = secrets.Set(account, key)
		}
	}
	if err != nil || len(key) != 32 {
		return nil, errors.New("无法访问系统凭据库，请解锁钥匙串或启用系统密钥服务后重试")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	s.aead, err = cipher.NewGCMWithRandomNonce(block)
	if err != nil || first {
		return nil, err
	}
	data, err := s.aead.Open(nil, nil, raw, []byte(account))
	if err != nil {
		return nil, errors.New("远程配置校验失败，已停止共享")
	}
	return data, nil
}
func (s *remoteStore) Save(data []byte) error {
	_, account := remoteCredential(s.path, mygo.IsDev())
	sealed := s.aead.Seal(nil, nil, data, []byte(account))
	if !s.createOnly {
		return writeAppSettings(s.path, sealed)
	}
	// Publish the entire first configuration atomically, without replacing
	// one created by a running application while registration was pending.
	return publishAppSettings(s.path, sealed, os.Link)
}
