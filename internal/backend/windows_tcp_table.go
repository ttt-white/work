package backend

import (
	"encoding/binary"
	"errors"
	"net/netip"
)

// Decode MIB_TCPTABLE_OWNER_PID / MIB_TCP6TABLE_OWNER_PID. The port is in
// network order in the first two bytes of a DWORD. No socket is opened.
func windowsListenerRows(data []byte, ipv6 bool) ([]localListener, error) {
	size, address, addressSize, port, state, family := 24, 4, 4, 8, 0, "IPv4"
	if ipv6 {
		size, address, addressSize, port, state, family = 56, 0, 16, 20, 48, "IPv6"
	}
	if len(data) < 4 || uint64(binary.LittleEndian.Uint32(data)) > uint64((len(data)-4)/size) {
		return nil, errors.New("Windows 端口表不完整")
	}
	count := int(binary.LittleEndian.Uint32(data))
	rows := make([]localListener, 0, count)
	for i := 0; i < count; i++ {
		row := data[4+i*size : 4+(i+1)*size]
		if binary.LittleEndian.Uint32(row[state:]) != 2 {
			continue
		} // MIB_TCP_STATE_LISTEN
		host, _ := netip.AddrFromSlice(row[address : address+addressSize])
		endpoint := netip.AddrPortFrom(host.Unmap(), binary.BigEndian.Uint16(row[port:])).String()
		pid := int(binary.LittleEndian.Uint32(row[size-4:]))
		if _, ok := ParseTerminalPort(endpoint, family, ""); ok && pid > 1 {
			rows = append(rows, localListener{pid: pid, address: endpoint, family: family})
		}
	}
	return rows, nil
}
