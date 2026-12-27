package plugins

import (
	"archive/zip"
	"bytes"
	"image"
	stdcolor "image/color"
	"image/png"
	"testing"
)

// Small, self-contained documents for the optional real-editor WebKit suite.
func editorSamples(t *testing.T) map[string][]byte {
	t.Helper()
	const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
	const rel = "http://schemas.openxmlformats.org/package/2006/relationships"
	document := func(main, contentType, content, overrides string, more map[string]string) []byte {
		t.Helper()
		var b bytes.Buffer
		w := zip.NewWriter(&b)
		files := map[string]string{
			"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/` + main + `" ContentType="application/vnd.openxmlformats-officedocument.` + contentType + `.main+xml"/>` + overrides + `</Types>`,
			"_rels/.rels":         `<Relationships xmlns="` + rel + `"><Relationship Id="rId1" Type="` + office + `/officeDocument" Target="` + main + `"/></Relationships>`,
			main:                  content,
		}
		for path, xml := range more {
			files[path] = xml
		}
		for path, xml := range files {
			f, err := w.Create(path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?>` + xml)); err != nil {
				t.Fatal(err)
			}
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
	docx := document("word/document.xml", "wordprocessingml.document", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Work plugin document</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`, "", nil)
	xlsx := document("xl/workbook.xml", "spreadsheetml.sheet", `<workbook xmlns="`+sheet+`" xmlns:r="`+office+`"><sheets><sheet name="PluginSheet" sheetId="1" r:id="rId1"/></sheets></workbook>`, `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`, map[string]string{
		"xl/_rels/workbook.xml.rels": `<Relationships xmlns="` + rel + `"><Relationship Id="rId1" Type="` + office + `/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
		"xl/worksheets/sheet1.xml":   `<worksheet xmlns="` + sheet + `"><dimension ref="A1:B1"/><sheetData><row r="1"><c r="A1"><v>42</v></c><c r="B1" t="inlineStr"><is><t>Example</t></is></c></row></sheetData></worksheet>`,
	})
	im := image.NewRGBA(image.Rect(0, 0, 128, 96))
	for y := range 96 {
		for x := range 128 {
			im.SetRGBA(x, y, stdcolor.RGBA{uint8(2 * x), uint8(y * 2), 191, 255})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, im); err != nil {
		t.Fatal(err)
	}
	return map[string][]byte{"demo.docx": docx, "demo.xlsx": xlsx, "demo.png": b.Bytes()}
}
