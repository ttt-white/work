package backend

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ttjl/work/internal/hostcontrol"
	"ttjl/work/internal/remote"
)

const hostReleaseBase = "https://github.com/ttt-white/work/releases/download/"
const hostReleasePublicKey = "/LvhYmLotIs8JRxeYM6FW+D0DNEeH53uEpKQM8z2evM="

var hostStable = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
var hostSHA256 = regexp.MustCompile(`^[a-f0-9]{64}$`)

type hostPackageManifest struct {
	Version         string `json:"version"`
	Target          string `json:"target"`
	URL             string `json:"url"`
	SHA256          string `json:"sha256"`
	Size            int64  `json:"size"`
	InstallerURL    string `json:"installerUrl"`
	InstallerSHA256 string `json:"installerSha256"`
	Signature       string `json:"signature"`
}

func (m hostPackageManifest) statement() string {
	return strings.Join([]string{"work-host-package-1", "version " + m.Version, "target " + m.Target, "url " + m.URL, "sha256 " + m.SHA256, "size " + strconv.FormatInt(m.Size, 10), "installer " + m.InstallerURL, "installer-sha256 " + m.InstallerSHA256, ""}, "\n")
}
func verifyHostPackage(m hostPackageManifest, version string, publicKey ed25519.PublicKey) error {
	base := hostReleaseBase + "v" + version + "/"
	if !hostStable.MatchString(version) || m.Version != version || m.Target != "windows-amd64" || m.URL != base+"work-host-"+version+"-windows-amd64.zip" || m.InstallerURL != base+"install-work-host-"+version+".ps1" || !hostSHA256.MatchString(m.SHA256) || !hostSHA256.MatchString(m.InstallerSHA256) || m.Size <= 0 || m.Size > 200<<20 {
		return errors.New("Windows 主机包信息与当前版本不匹配")
	}
	signature, err := base64.StdEncoding.DecodeString(m.Signature)
	if err != nil || !ed25519.Verify(publicKey, []byte(m.statement()), signature) {
		return errors.New("Windows 主机包签名校验失败")
	}
	return nil
}
func fetchHostPackage(ctx context.Context, version string, client *http.Client) (hostPackageManifest, error) {
	var m hostPackageManifest
	if !hostStable.MatchString(version) {
		return m, errors.New("当前为开发版本，无法生成下载命令；请安装已发布且包含 Windows 主机包的正式版本")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, hostReleaseBase+"v"+version+"/work-host-"+version+"-windows-amd64.json", nil)
	if err != nil {
		return m, err
	}
	res, err := client.Do(req)
	if err != nil {
		return m, errors.New("无法检查 Windows 主机发行包，请检查网络后重试")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return m, fmt.Errorf("当前版本 %s 尚无可用的 Windows x64 主机包（HTTP %d），请等待该版本发布或更新 Work", version, res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, (16<<10)+1))
	if err != nil || len(b) > 16<<10 {
		return m, errors.New("无法读取 Windows 主机包清单")
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&m) != nil || d.Decode(new(any)) != io.EOF {
		return m, errors.New("Windows 主机包清单无效")
	}
	key, _ := base64.StdEncoding.DecodeString(hostReleasePublicKey)
	return m, verifyHostPackage(m, version, key)
}

type HostSetup struct {
	Command  string        `json:"command"`
	Version  string        `json:"version"`
	Size     int64         `json:"size"`
	Expires  int64         `json:"expires"`
	Revision uint64        `json:"revision"`
	Device   remote.Device `json:"device"`
}

func hostSetupCommand(m hostPackageManifest, s hostcontrol.Setup) string {
	b, _ := json.Marshal(s)
	config := base64.StdEncoding.EncodeToString(b)
	// Every interpolated value is either a validated release URL, digest,
	// semver or base64 JSON. Names and addresses are never PowerShell source.
	return "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $s=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()+'.ps1'); try { Invoke-WebRequest -UseBasicParsing -Uri '" + m.InstallerURL + "' -OutFile $s; if ((Get-FileHash -LiteralPath $s -Algorithm SHA256).Hash.ToLowerInvariant() -ne '" + m.InstallerSHA256 + "') { throw 'Work Host installer checksum mismatch' }; & $s -Version '" + m.Version + "' -PackageSha256 '" + m.SHA256 + "' -Config '" + config + "' } finally { Remove-Item -LiteralPath $s -Force -ErrorAction SilentlyContinue }"
}

// PrepareHostSetup is a local MyGo binding, deliberately absent from the
// remote router. The relay secret is entered on Windows and never returned here.
func (r *RemoteService) PrepareHostSetup(ctx context.Context, settings remote.Settings) (HostSetup, error) {
	return r.prepareHostSetup(ctx, settings, func(ctx context.Context) (hostPackageManifest, error) {
		return fetchHostPackage(ctx, appVersion(), http.DefaultClient)
	})
}

func (r *RemoteService) prepareHostSetup(ctx context.Context, settings remote.Settings, release func(context.Context) (hostPackageManifest, error)) (HostSetup, error) {
	if r.window(ctx) != "" {
		return HostSetup{}, errRemoteUnsupported
	}
	if len(settings.Name) == 0 || len(settings.Name) > 64 || strings.TrimSpace(settings.Name) != settings.Name || strings.ContainsAny(settings.Name, "\r\n\x00") || settings.Port < 1024 || settings.Port > 65535 || (settings.Mode != "lan" && settings.Mode != "relay" && settings.Mode != "auto") {
		return HostSetup{}, errors.New("请检查主机名称、连接方式和端口")
	}
	if settings.Mode != "lan" && strings.TrimSpace(settings.Relay) == "" {
		return HostSetup{}, errors.New("请填写 Windows 主机使用的中继地址；密钥稍后在 Windows 输入")
	}
	m, err := release(ctx)
	if err != nil {
		return HostSetup{}, err
	}
	n, err := r.local(ctx)
	if err != nil {
		return HostSetup{}, err
	}
	request, err := n.IssueRequest()
	if err != nil {
		return HostSetup{}, err
	}
	settings.Enabled = true
	return HostSetup{
		Command: hostSetupCommand(m, hostcontrol.Setup{Settings: settings, Request: request.Link}),
		Version: m.Version, Size: m.Size, Expires: request.Expires, Device: request.Device, Revision: request.Revision,
	}, nil
}
