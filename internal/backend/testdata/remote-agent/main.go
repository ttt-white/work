// A deterministic AI CLI fixture for the Windows headless integration test.
package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"
	"time"
)

func main() {
	input := bufio.NewScanner(os.Stdin)
	if !input.Scan() {
		os.Exit(1)
	}
	if strings.Contains(input.Text(), "request-approval") {
		fmt.Println(`{"type":"control_request","request_id":"p","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo local"},"tool_use_id":"cmd"}}`)
		if !input.Scan() || !strings.Contains(input.Text(), `"behavior":"deny"`) {
			os.Exit(1)
		}
		fmt.Println(`{"type":"result","subtype":"success","result":"denied"}`)
		return
	}
	fmt.Println(`{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"first"}}}`)
	time.Sleep(500 * time.Millisecond)
	fmt.Println(`{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"second"}}}`)
	fmt.Println(`{"type":"result","subtype":"success"}`)
}
