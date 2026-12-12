; The stock NSIS association macro also replaces the extension's default
; handler. This viewer only belongs in Open With. Leave UserChoice alone.
!define ORG_CLASS "com.chadhs.markup-preview.org"
!define MARKDOWN_CLASS "com.chadhs.markup-preview.markdown"
!define ASCIIDOC_CLASS "com.chadhs.markup-preview.asciidoc"

!macro registerViewer CLASS DESCRIPTION
  WriteRegStr HKCU "Software\Classes\${CLASS}" "" "${DESCRIPTION}"
  WriteRegStr HKCU "Software\Classes\${CLASS}\DefaultIcon" "" '"$appExe",0'
  WriteRegStr HKCU "Software\Classes\${CLASS}\shell\open" "" "Open with Markup Preview"
  WriteRegStr HKCU "Software\Classes\${CLASS}\shell\open\command" "" '"$appExe" "%1"'
!macroend

!macro removeLegacyDefault EXT CLASS
  ; Previous builds left this fallback behind, even after uninstall. Only
  ; clear our own value. A previously overwritten handler cannot be recovered.
  ReadRegStr $R0 HKCU "Software\Classes\.${EXT}" ""
  ${If} $R0 == "${CLASS}"
    DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
  ${EndIf}
  ClearErrors
!macroend

!macro addOpenWith EXT CLASS
  !insertmacro removeLegacyDefault "${EXT}" "${CLASS}"
  WriteRegNone HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${CLASS}"
!macroend

!macro removeOpenWith EXT CLASS
  !insertmacro removeLegacyDefault "${EXT}" "${CLASS}"
  ; The shared key can contain other applications' values even when it
  ; has no subkeys. Delete only the named registration.
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${CLASS}"
!macroend

!macro registerFileAssociations
  !insertmacro registerViewer "${ORG_CLASS}" "Org document"
  !insertmacro registerViewer "${MARKDOWN_CLASS}" "Markdown document"
  !insertmacro registerViewer "${ASCIIDOC_CLASS}" "AsciiDoc document"
  !insertmacro addOpenWith org "${ORG_CLASS}"
  !insertmacro addOpenWith md "${MARKDOWN_CLASS}"
  !insertmacro addOpenWith markdown "${MARKDOWN_CLASS}"
  !insertmacro addOpenWith adoc "${ASCIIDOC_CLASS}"
  !insertmacro addOpenWith asciidoc "${ASCIIDOC_CLASS}"
  System::Call 'shell32::SHChangeNotify(i, i, p, p) v (0x08000000, 0, 0, 0)'
!macroend

!macro unregisterFileAssociations
  !insertmacro removeOpenWith org "${ORG_CLASS}"
  !insertmacro removeOpenWith md "${MARKDOWN_CLASS}"
  !insertmacro removeOpenWith markdown "${MARKDOWN_CLASS}"
  !insertmacro removeOpenWith adoc "${ASCIIDOC_CLASS}"
  !insertmacro removeOpenWith asciidoc "${ASCIIDOC_CLASS}"
  DeleteRegKey HKCU "Software\Classes\${ORG_CLASS}"
  DeleteRegKey HKCU "Software\Classes\${MARKDOWN_CLASS}"
  DeleteRegKey HKCU "Software\Classes\${ASCIIDOC_CLASS}"
  System::Call 'shell32::SHChangeNotify(i, i, p, p) v (0x08000000, 0, 0, 0)'
!macroend
