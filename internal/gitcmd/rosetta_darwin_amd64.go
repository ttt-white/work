package gitcmd

import "golang.org/x/sys/unix"

func init() {
	value, err := unix.SysctlUint32("sysctl.proc_translated")
	translated = err == nil && value == 1
}
