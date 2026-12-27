package main

import (
	"fmt"
	"log"
	"os"
	"path/filepath"

	"ttjl/work/packages/plugin-sdk"
)

func main() {
	name, data, err := pluginsdk.Archive()
	if err != nil {
		log.Fatal(err)
	}
	path := filepath.Join("build", "plugins", name)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0644); err != nil {
		log.Fatal(err)
	}
	fmt.Println(path)
}
