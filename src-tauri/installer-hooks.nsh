; Replaces the old Electron version (1.x) when it is installed. Its data folder is shared with this app and
; is not touched. The key is the one electron-builder derived from "com.chitradarpan.planner".
!define OLD_KEY "Software\96f33760-9540-51be-91fc-3f203c1db512"
!define OLD_UNINSTALLER "Uninstall Chitradarpan Planner.exe"

!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1
  StrCpy $R1 "user"
  ReadRegStr $R0 HKCU "${OLD_KEY}" "InstallLocation"
  ${If} $R0 == ""
    ; The old setup could also install for everyone on the PC.
    StrCpy $R1 "everyone"
    SetRegView 64
    ReadRegStr $R0 HKLM "${OLD_KEY}" "InstallLocation"
    SetRegView lastused
  ${EndIf}
  ${If} $R0 != ""
  ${AndIf} ${FileExists} "$R0\${OLD_UNINSTALLER}"
    ; The Google details may sit in the old program folder, which the uninstaller deletes.
    ${If} ${FileExists} "$R0\.env"
    ${AndIfNot} ${FileExists} "$APPDATA\chitradarpan-planner-desktop\.env"
      CreateDirectory "$APPDATA\chitradarpan-planner-desktop"
      CopyFiles /SILENT "$R0\.env" "$APPDATA\chitradarpan-planner-desktop\.env"
    ${EndIf}
    ; _?= makes it run in place, so the wait really lasts until it is done.
    ${If} $R1 == "user"
      ExecWait '"$R0\${OLD_UNINSTALLER}" /S _?=$R0'
    ${Else}
      ExecShellWait "runas" "$R0\${OLD_UNINSTALLER}" "/S /allusers _?=$R0"
    ${EndIf}
    Delete "$R0\${OLD_UNINSTALLER}"
    RMDir "$R0"
  ${EndIf}
  Pop $R1
  Pop $R0
!macroend
