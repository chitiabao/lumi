Unicode true
RequestExecutionLevel user
ManifestDPIAware true
!include MUI2.nsh
!include LogicLib.nsh
!include x64.nsh

!if "${EDITION}" == "Full"
  !define ENTRY "Lumi.exe"
!else if "${EDITION}" == "Lite"
  !define ENTRY "index.html"
!else
  !error "Unknown edition"
!endif
!ifdef TESTROOT
  !define ROOT "${TESTROOT}\${EDITION}"
  !define DESK "${TESTROOT}\Desktop"
  !define MENU "${TESTROOT}\Programs"
!else
  !define ROOT "$LOCALAPPDATA\Programs\Lumi${EDITION}"
  !define DESK "$DESKTOP"
  !define MENU "$SMPROGRAMS"
!endif
!define TITLE "Lumi ${EDITION}${SUFFIX}"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lumi${EDITION}${SUFFIX}"
Name "${TITLE}"
OutFile "${OUTPUT}"
InstallDir "${ROOT}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${TITLE}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "${TITLE} 安装程序"
VIAddVersionKey "LegalCopyright" "Lumi"
SetCompressor /SOLID lzma
SetCompressorDictSize 32
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

; Reset /D and _?= overrides. Never obtain the deletion root from the registry.
!macro CheckRoot PREFIX
Function ${PREFIX}CheckRoot
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "需要 Windows x64。" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $INSTDIR "${ROOT}"
  StrCpy $0 "$INSTDIR"
  Call ${PREFIX}CheckTree
  !if "${EDITION}" == "Full"
    retry:
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\LumiFullDesktop") p.r1'
    ${If} $1 != 0
      System::Call 'kernel32::CloseHandle(p r1)'
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请从托盘退出 Lumi Full 后重试。" /SD IDCANCEL IDRETRY retry
      Abort
    ${EndIf}
  !endif
FunctionEnd

; Refuse redirected directories, including junctions inside an old installation.
Function ${PREFIX}CheckTree
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
  StrCmp $1 -1 done
  IntOp $2 $1 & 0x400
  ${If} $2 != 0
    MessageBox MB_ICONSTOP "安装目录包含链接，已停止操作。$\r$\n$0" /SD IDOK
    Abort
  ${EndIf}
  IntOp $2 $1 & 0x10
  StrCmp $2 0 done
  FindFirst $3 $4 "$0\*"
  loop:
    StrCmp $4 "" finish
    StrCmp $4 "." next
    StrCmp $4 ".." next
    Push $3
    Push $0
    StrCpy $0 "$0\$4"
    Call ${PREFIX}CheckTree
    Pop $0
    Pop $3
    next:
    FindNext $3 $4
    Goto loop
  finish:
  FindClose $3
  done:
FunctionEnd
!macroend
!insertmacro CheckRoot ""
!insertmacro CheckRoot "un."

Function .onInit
  Call CheckRoot
  IfFileExists "$INSTDIR\*" 0 ready
  IfFileExists "$INSTDIR\.Lumi${EDITION}${SUFFIX}" upgrade
  MessageBox MB_ICONSTOP "安装目录已被其他文件占用，已停止安装。" /SD IDOK
  Abort
  upgrade:
  !if "${EDITION}" == "Lite"
    MessageBox MB_OKCANCEL "请先关闭 Lumi Lite 浏览器标签页，再继续升级。" /SD IDOK IDCANCEL cancel
    Goto ready
    cancel:
    Abort
  !endif
  ready:
FunctionEnd
Function un.onInit
  Call un.CheckRoot
  IfFileExists "$INSTDIR\.Lumi${EDITION}${SUFFIX}" +2
  Abort
FunctionEnd

; Only remove the files and runtime subdirectories belonging to this edition.
!macro RemovePayload
  Delete "$INSTDIR\${ENTRY}"
  Delete "$INSTDIR\THIRD-PARTY.txt"
  Delete "$INSTDIR\LICENSE"
  !if "${EDITION}" == "Full"
    Delete "$INSTDIR\node.exe"
    RMDir /r "$INSTDIR\studio"
    RMDir /r "$INSTDIR\python"
    RMDir /r "$INSTDIR\backend"
    RMDir /r "$INSTDIR\engine"
    RMDir /r "$INSTDIR\schema"
    RMDir /r "$INSTDIR\examples"
  !endif
!macroend

Section
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\.Lumi${EDITION}${SUFFIX}" 0 fresh
  !insertmacro RemovePayload
  fresh:
  FileOpen $0 "$INSTDIR\.Lumi${EDITION}${SUFFIX}" w
  FileWrite $0 "${VERSION}"
  FileClose $0
  File /r "${PAYLOAD}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "${MENU}"
  CreateDirectory "${DESK}"
  CreateShortcut "${MENU}\${TITLE}.lnk" "$INSTDIR\${ENTRY}"
  CreateShortcut "${DESK}\${TITLE}.lnk" "$INSTDIR\${ENTRY}"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${TITLE}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Lumi"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section Uninstall
  SetOutPath "$TEMP"
  !insertmacro RemovePayload
  Delete "$INSTDIR\.Lumi${EDITION}${SUFFIX}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "${MENU}\${TITLE}.lnk"
  Delete "${DESK}\${TITLE}.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
