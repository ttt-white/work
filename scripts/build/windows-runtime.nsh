; EdgeUpdate registers the machine runtime in the 32-bit registry view on
; both architectures. Never install software or open a URL in silent mode.
!define WORK_WEBVIEW_KEY "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!macro customInit
  Push $0
  SetRegView 32
  ReadRegStr $0 HKLM "${WORK_WEBVIEW_KEY}" "pv"
  StrCmp $0 "" workCheckUser
  StrCmp $0 "0.0.0.0" workCheckUser workRuntimeReady
  workCheckUser:
  ReadRegStr $0 HKCU "${WORK_WEBVIEW_KEY}" "pv"
  StrCmp $0 "" workRuntimeMissing
  StrCmp $0 "0.0.0.0" workRuntimeMissing workRuntimeReady
  workRuntimeMissing:
  IfSilent workRuntimeAbort
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "Work 需要 Microsoft Edge WebView2 Runtime。是否打开微软下载页？安装运行时后请重新运行安装程序。" IDNO workRuntimeAbort
  ExecShell "open" "https://developer.microsoft.com/microsoft-edge/webview2/"
  workRuntimeAbort:
  SetErrorLevel 2
  Abort
  workRuntimeReady:
  Pop $0
  ClearErrors
!macroend
