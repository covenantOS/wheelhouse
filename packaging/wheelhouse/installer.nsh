; Wheelhouse NSIS include, referenced by brand.json (`nsisInclude`).
; electron-builder resolves `nsis.include` to an absolute repo path, so __FILEDIR__
; here is packaging/wheelhouse inside the checkout; pull in the upstream macros first.
!include "${__FILEDIR__}/../../apps/desktop/resources/installer.nsh"

!define WHEELHOUSE_REG_APP "Wheelhouse"
!define WHEELHOUSE_URL_PROGID "Wheelhouse.URL"
!define WHEELHOUSE_HTML_PROGID "Wheelhouse.HTML"
!define WHEELHOUSE_CAPABILITIES "Software\${WHEELHOUSE_REG_APP}\Capabilities"

!define WHEELHOUSE_LEGACY_GUID "3507355b-6601-5089-bb03-a67d12d6bf65"
!define WHEELHOUSE_DEDICATED_DIR_NAME "\Wheelhouse"

!macro WheelhouseDefineForeignProductCheck PREFIX
Function ${PREFIX}WheelhouseForeignProduct
  Exch $0
  Push $1
  Push $2
  StrCpy $1 ""
  IfFileExists "$0\T3 Code (Nightly).exe" 0 +3
    StrCpy $1 "T3 Code (Nightly)"
    Goto wheelhouse_found
  IfFileExists "$0\T3 Code.exe" 0 +3
    StrCpy $1 "T3 Code"
    Goto wheelhouse_found
  IfFileExists "$0\T3 Code (Alpha).exe" 0 +3
    StrCpy $1 "T3 Code (Alpha)"
    Goto wheelhouse_found
  IfFileExists "$0\T3 Code (Beta).exe" 0 +3
    StrCpy $1 "T3 Code (Beta)"
    Goto wheelhouse_found
  IfFileExists "$0\t3code.exe" 0 +3
    StrCpy $1 "T3 Code"
    Goto wheelhouse_found
  FindFirst $2 $1 "$0\Uninstall*.exe"
  wheelhouse_scan:
    StrCmp $1 "" wheelhouse_scan_done
    StrCmp $1 "Uninstall Wheelhouse.exe" wheelhouse_scan_next
    Goto wheelhouse_scan_done
  wheelhouse_scan_next:
    FindNext $2 $1
    Goto wheelhouse_scan
  wheelhouse_scan_done:
  FindClose $2
  wheelhouse_found:
  Pop $2
  Exch $1
  Exch
  Pop $0
FunctionEnd
!macroend

!ifdef BUILD_UNINSTALLER
  !insertmacro WheelhouseDefineForeignProductCheck "un."
!else
  !insertmacro WheelhouseDefineForeignProductCheck ""

  Function WheelhouseMigrateLegacyInstall
    Push $0
    Push $1
    ReadRegStr $0 HKCU "Software\${WHEELHOUSE_LEGACY_GUID}" "InstallLocation"
    StrCmp $0 "" wheelhouse_legacy_done
    Push $0
    Call WheelhouseForeignProduct
    Pop $1
    StrCmp $1 "" wheelhouse_legacy_done
    Delete "$0\Uninstall Wheelhouse.exe"
    Delete "$0\Wheelhouse.exe"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${WHEELHOUSE_LEGACY_GUID}"
    DeleteRegKey HKCU "Software\${WHEELHOUSE_LEGACY_GUID}"
    wheelhouse_legacy_done:
    Pop $1
    Pop $0
  FunctionEnd
!endif

!macro customInit
  Call WheelhouseMigrateLegacyInstall
  Push $INSTDIR
  Call WheelhouseForeignProduct
  Pop $R0
  ${If} $R0 != ""
    SetErrorLevel 2
    MessageBox MB_OK|MB_ICONSTOP "Wheelhouse cannot install into $INSTDIR because that folder already holds $R0.$\r$\n$\r$\nNothing was changed. Run the installer again without choosing that folder; Wheelhouse installs to its own folder by default." /SD IDOK
    Abort
  ${EndIf}
!macroend

!macro customRemoveFiles
  Push $INSTDIR
  Call un.WheelhouseForeignProduct
  Pop $R0
  StrCpy $R1 $INSTDIR 11 -11
  ${If} $R0 == ""
  ${AndIf} $R1 == "${WHEELHOUSE_DEDICATED_DIR_NAME}"
    ${if} ${isUpdated}
      CreateDirectory "$PLUGINSDIR\old-install"

      Push ""
      Call un.atomicRMDir
      Pop $R0

      ${if} $R0 != 0
        DetailPrint "File is busy, aborting: $R0"

        Push ""
        Call un.restoreFiles
        Pop $R0

        Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
      ${endif}
    ${endif}

    SetOutPath $TEMP
    RMDir /r $INSTDIR
  ${Else}
    DetailPrint "Not a dedicated Wheelhouse folder; removing only Wheelhouse's own files from $INSTDIR"
    SetOutPath $TEMP
    Delete "$INSTDIR\Wheelhouse.exe"
    Delete "$INSTDIR\Uninstall Wheelhouse.exe"
  ${EndIf}
!macroend

; Inserted inside the install section by installSection.nsh, after the files are
; on disk, so $appExe already points at the installed executable. Registers
; Wheelhouse as a default-browser candidate (Capabilities + RegisteredApplications)
; and the wheelhouse:// handler. Upstream t3code:// registrations stay untouched.
!macro registerFileAssociations
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}" "ApplicationName" "Wheelhouse"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}" "ApplicationDescription" "Agent-native browser by Keystone built on T3 Code"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}" "ApplicationIcon" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\URLAssociations" "http" "${WHEELHOUSE_URL_PROGID}"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\URLAssociations" "https" "${WHEELHOUSE_URL_PROGID}"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\FileAssociations" ".htm" "${WHEELHOUSE_HTML_PROGID}"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\FileAssociations" ".html" "${WHEELHOUSE_HTML_PROGID}"
  WriteRegStr SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\FileAssociations" ".xhtml" "${WHEELHOUSE_HTML_PROGID}"
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "${WHEELHOUSE_REG_APP}" "${WHEELHOUSE_CAPABILITIES}"

  WriteRegStr SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\App Paths\Wheelhouse.exe" "" "$appExe"
  WriteRegStr SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\App Paths\Wheelhouse.exe" "Path" "$INSTDIR"

  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_URL_PROGID}" "" "Wheelhouse web URL"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_URL_PROGID}" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_URL_PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_URL_PROGID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_URL_PROGID}\shell\open\command" "" '"$appExe" "%1"'

  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_HTML_PROGID}" "" "Wheelhouse HTML document"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_HTML_PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_HTML_PROGID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_HTML_PROGID}\shell\open\command" "" '"$appExe" "%1"'

  WriteRegStr SHELL_CONTEXT "Software\Classes\wheelhouse" "" "URL:Wheelhouse"
  WriteRegStr SHELL_CONTEXT "Software\Classes\wheelhouse" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\wheelhouse\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\wheelhouse\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\wheelhouse\shell\open\command" "" '"$appExe" "%1"'

  WriteRegNone SHELL_CONTEXT "Software\Classes\.htm\OpenWithProgids" "${WHEELHOUSE_HTML_PROGID}"
  WriteRegNone SHELL_CONTEXT "Software\Classes\.html\OpenWithProgids" "${WHEELHOUSE_HTML_PROGID}"
  WriteRegNone SHELL_CONTEXT "Software\Classes\.xhtml\OpenWithProgids" "${WHEELHOUSE_HTML_PROGID}"
  WriteRegNone SHELL_CONTEXT "Software\Classes\http\OpenWithProgids" "${WHEELHOUSE_URL_PROGID}"
  WriteRegNone SHELL_CONTEXT "Software\Classes\https\OpenWithProgids" "${WHEELHOUSE_URL_PROGID}"
!macroend

; Inserted by uninstaller.nsh before the install directory is removed. Deletes only
; keys this include wrote; stock T3 Code registrations are never touched.
!macro customUnInstall
  DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "${WHEELHOUSE_REG_APP}"
  DeleteRegKey SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\URLAssociations"
  DeleteRegKey SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}\FileAssociations"
  DeleteRegKey SHELL_CONTEXT "${WHEELHOUSE_CAPABILITIES}"
  DeleteRegKey SHELL_CONTEXT "Software\${WHEELHOUSE_REG_APP}"
  DeleteRegKey SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\App Paths\Wheelhouse.exe"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_URL_PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${WHEELHOUSE_HTML_PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\wheelhouse"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.htm\OpenWithProgids" "${WHEELHOUSE_HTML_PROGID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.html\OpenWithProgids" "${WHEELHOUSE_HTML_PROGID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.xhtml\OpenWithProgids" "${WHEELHOUSE_HTML_PROGID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\http\OpenWithProgids" "${WHEELHOUSE_URL_PROGID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\https\OpenWithProgids" "${WHEELHOUSE_URL_PROGID}"
!macroend
