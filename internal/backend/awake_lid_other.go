//go:build !darwin || ios

package backend

func (*awakeController) detectLid() {}
