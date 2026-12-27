!include "${__FILEDIR__}/windows-runtime.nsh"
; Keep the stock MyGo install, signature and uninstall workflow. A single
; dictionary can span the Go executable, standalone CLI and offline assets.
SetCompressorDictSize 64
!macro customInstall
  ExecWait '"$INSTDIR\Work.exe" --prepare-frontend' $0
  ; The stored ZIP is also signed by its compiled digest. On a read-only
  ; volume or a failed conversion the installed app can still open it.
  ClearErrors
!macroend
