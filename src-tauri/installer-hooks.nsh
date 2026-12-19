; Tauri removes only installed files and uses non-recursive RMDir for $INSTDIR.
; Its optional recursive AppData cleanup must not reach a workspace, including
; custom installs under the WebView profile or a migrated workspace there.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\data\app.db"
  ${OrIf} ${FileExists} "$INSTDIR\data\workspace.json"
  ${OrIf} ${FileExists} "$LOCALAPPDATA\mona-canvas\data\workspace.json"
  ${OrIf} ${FileExists} "$LOCALAPPDATA\${BUNDLEID}\data\app.db"
  ${OrIf} ${FileExists} "$APPDATA\${BUNDLEID}\data\app.db"
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
!macroend
