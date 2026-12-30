Unicode true
!include "MUI2.nsh"
Name "PlayWave"
OutFile "../dist/PlayWave-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\PlayWave"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AutoCloseWindow true
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlayWave"
VIProductVersion "2.0.1.0"
VIAddVersionKey "ProductName" "PlayWave"
VIAddVersionKey "FileDescription" "PlayWave 2.0.1 Beta Setup"
VIAddVersionKey "FileVersion" "2.0.1 Beta"
VIAddVersionKey "LegalCopyright" "MrDay7s1204"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section
  nsExec::Exec 'taskkill /F /IM PlayWave.exe'
  Sleep 800
  SetOutPath "$INSTDIR"
  File /r "../dist/win-unpacked/*.*"
  WriteUninstaller "$INSTDIR\Uninstall PlayWave.exe"
  CreateShortcut "$DESKTOP\PlayWave.lnk" "$INSTDIR\PlayWave.exe"
  CreateShortcut "$SMPROGRAMS\PlayWave.lnk" "$INSTDIR\PlayWave.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "PlayWave"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "2.0.1 Beta"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "MrDay7s1204"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\PlayWave.exe"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall PlayWave.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd

Function .onInstSuccess
  IfSilent +2
  Exec '"$INSTDIR\PlayWave.exe"'
FunctionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM PlayWave.exe'
  Sleep 800
  Delete "$DESKTOP\PlayWave.lnk"
  Delete "$SMPROGRAMS\PlayWave.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.mrday7s1204.playwave"
  DeleteRegKey HKCU "${UNKEY}"
  RMDir /r "$INSTDIR"
SectionEnd
