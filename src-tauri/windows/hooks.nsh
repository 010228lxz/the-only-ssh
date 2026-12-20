; The Only SSH installer hooks: on update, silently uninstall the old version first (settings live in APPDATA and are not affected), then launch the app after installing
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    ; The new /D= destination can differ from the previous install folder.
    ReadRegStr $3 SHCTX "${MANUPRODUCTKEY}" ""
    ${If} $3 == ""
      StrCpy $3 "$INSTDIR"
    ${EndIf}
    ExecWait '$0 /S' $1
    ; The uninstaller copies itself to a temp directory and runs asynchronously, so poll until the old main executable is really gone
    ${For} $2 1 60
      ${If} ${FileExists} "$3\${MAINBINARYNAME}.exe"
        Sleep 250
      ${Else}
        ${Break}
      ${EndIf}
    ${Next}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Exec '"$INSTDIR\${MAINBINARYNAME}.exe"'
!macroend
