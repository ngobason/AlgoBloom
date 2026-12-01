package service

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// CanonicalizeCode strips language comments and normalizes non-semantic whitespace
// on the server side so cosmetic edits cannot bypass ai_cache (ADR-05).
func CanonicalizeCode(language, source string) string {
	normalized := strings.ReplaceAll(source, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")

	switch language {
	case "python3":
		return canonicalizePython(normalized)
	case "cpp17", "cpp20":
		return canonicalizeCPP(normalized)
	default:
		return canonicalizeCPP(normalized)
	}
}

// CanonicalSHA256 returns the lowercase 64-char SHA-256 hex digest of CanonicalizeCode.
func CanonicalSHA256(language, source string) string {
	canonical := CanonicalizeCode(language, source)
	sum := sha256.Sum256([]byte(canonical))
	return hex.EncodeToString(sum[:])
}

func canonicalizeCPP(src string) string {
	type tokenKind int
	const (
		tokCode tokenKind = iota
		tokLit
		tokPreproc
		tokSpace
	)
	type segment struct {
		kind tokenKind
		text string
	}

	var segs []segment
	var buf strings.Builder
	flushCode := func() {
		if buf.Len() > 0 {
			segs = append(segs, segment{kind: tokCode, text: buf.String()})
			buf.Reset()
		}
	}

	n := len(src)
	i := 0
	atLineStart := true
	inBlockComment := false

	for i < n {
		if inBlockComment {
			if i+1 < n && src[i] == '*' && src[i+1] == '/' {
				inBlockComment = false
				i += 2
				segs = append(segs, segment{kind: tokSpace, text: " "})
				continue
			}
			if src[i] == '\n' {
				atLineStart = true
			}
			i++
			continue
		}

		ch := src[i]

		// Line comment
		if ch == '/' && i+1 < n && src[i+1] == '/' {
			flushCode()
			i += 2
			for i < n && src[i] != '\n' {
				i++
			}
			if i < n && src[i] == '\n' {
				i++
				atLineStart = true
				segs = append(segs, segment{kind: tokSpace, text: " "})
			}
			continue
		}

		// Block comment
		if ch == '/' && i+1 < n && src[i+1] == '*' {
			flushCode()
			inBlockComment = true
			i += 2
			continue
		}

		// Preprocessor directive at logical line start
		if atLineStart && ch == '#' {
			flushCode()
			var pp strings.Builder
			pp.WriteByte('#')
			i++
			// Consume horizontal whitespace directly after '#'
			for i < n && (src[i] == ' ' || src[i] == '\t') {
				i++
			}
			for i < n {
				if src[i] == '\\' && i+1 < n && src[i+1] == '\n' {
					i += 2
					pp.WriteByte(' ')
					continue
				}
				if src[i] == '/' && i+1 < n && src[i+1] == '/' {
					for i < n && src[i] != '\n' {
						i++
					}
					break
				}
				if src[i] == '/' && i+1 < n && src[i+1] == '*' {
					i += 2
					for i+1 < n && !(src[i] == '*' && src[i+1] == '/') {
						i++
					}
					if i+1 < n {
						i += 2
					}
					pp.WriteByte(' ')
					continue
				}
				if src[i] == '\n' {
					i++
					break
				}
				if src[i] == ' ' || src[i] == '\t' {
					pp.WriteByte(' ')
					for i < n && (src[i] == ' ' || src[i] == '\t') {
						i++
					}
					continue
				}
				pp.WriteByte(src[i])
				i++
			}
			segs = append(segs, segment{kind: tokPreproc, text: strings.TrimSpace(pp.String())})
			atLineStart = true
			continue
		}

		// C++11 raw string literal: R"delim(...)delim"
		if ch == 'R' && i+1 < n && src[i+1] == '"' {
			if endIdx, ok := scanCPPRawString(src, i+2); ok {
				flushCode()
				segs = append(segs, segment{kind: tokLit, text: src[i:endIdx]})
				i = endIdx
				atLineStart = false
				continue
			}
		}

		// Standard string or char literal
		if ch == '"' || ch == '\'' {
			flushCode()
			quote := ch
			start := i
			i++
			for i < n {
				if src[i] == '\\' && i+1 < n {
					i += 2
					continue
				}
				if src[i] == quote {
					i++
					break
				}
				if src[i] == '\n' {
					break
				}
				i++
			}
			segs = append(segs, segment{kind: tokLit, text: src[start:i]})
			atLineStart = false
			continue
		}

		if ch == ' ' || ch == '\t' || ch == '\n' {
			flushCode()
			if ch == '\n' {
				atLineStart = true
			}
			segs = append(segs, segment{kind: tokSpace, text: " "})
			i++
			continue
		}

		atLineStart = false
		buf.WriteByte(ch)
		i++
	}
	flushCode()

	var out strings.Builder
	needSpace := false
	lastByte := byte(0)

	for idx, seg := range segs {
		switch seg.kind {
		case tokSpace:
			if out.Len() > 0 && lastByte != '\n' {
				needSpace = true
			}
		case tokPreproc:
			if out.Len() > 0 && lastByte != '\n' {
				out.WriteByte('\n')
			}
			out.WriteString(seg.text)
			out.WriteByte('\n')
			lastByte = '\n'
			needSpace = false
		case tokLit:
			if needSpace && !isDelimiterByte(lastByte) {
				out.WriteByte(' ')
			}
			out.WriteString(seg.text)
			if len(seg.text) > 0 {
				lastByte = seg.text[len(seg.text)-1]
			}
			needSpace = false
		case tokCode:
			for j := 0; j < len(seg.text); j++ {
				b := seg.text[j]
				if isDelimiterByte(b) {
					needSpace = false
					out.WriteByte(b)
					lastByte = b
					continue
				}
				if needSpace && !isDelimiterByte(lastByte) && lastByte != '\n' {
					out.WriteByte(' ')
				}
				needSpace = false
				out.WriteByte(b)
				lastByte = b
			}
			if idx+1 < len(segs) && segs[idx+1].kind == tokSpace {
				needSpace = true
			}
		}
	}

	return strings.TrimSpace(out.String())
}

func scanCPPRawString(src string, delimStart int) (int, bool) {
	n := len(src)
	parenIdx := -1
	for j := delimStart; j < n && j-delimStart <= 16; j++ {
		if src[j] == '(' {
			parenIdx = j
			break
		}
		if src[j] == ' ' || src[j] == '\t' || src[j] == '\n' || src[j] == '\\' || src[j] == ')' {
			return 0, false
		}
	}
	if parenIdx < 0 {
		return 0, false
	}
	closing := ")" + src[delimStart:parenIdx] + "\""
	endPos := strings.Index(src[parenIdx+1:], closing)
	if endPos < 0 {
		return n, true
	}
	return parenIdx + 1 + endPos + len(closing), true
}

func canonicalizePython(src string) string {
	lines := strings.Split(src, "\n")
	outLines := make([]string, 0, len(lines))

	inTriple := ""
	for _, rawLine := range lines {
		// Preserve multiline triple-quoted string bodies untouched.
		if inTriple != "" {
			endIdx := strings.Index(rawLine, inTriple)
			if endIdx >= 0 {
				inTriple = ""
			}
			outLines = append(outLines, rawLine)
			continue
		}

		// Measure leading indentation (tabs -> 4 spaces).
		indentCount := 0
		pos := 0
	loop:
		for pos < len(rawLine) {
			switch rawLine[pos] {
			case ' ':
				indentCount++
				pos++
			case '\t':
				indentCount += 4
				pos++
			default:
				break loop
			}
		}

		rest := rawLine[pos:]
		if rest == "" {
			continue
		}

		var body strings.Builder
		n := len(rest)
		i := 0
		pendingSpace := false

		for i < n {
			// Triple-quoted strings
			if i+2 < n && (rest[i:i+3] == `"""` || rest[i:i+3] == `'''`) {
				delim := rest[i : i+3]
				if pendingSpace && body.Len() > 0 && !isPythonDelimiterByte(lastByteOf(body.String())) {
					body.WriteByte(' ')
				}
				pendingSpace = false
				body.WriteString(delim)
				i += 3
				closed := false
				for i < n {
					if i+2 < n && rest[i:i+3] == delim {
						body.WriteString(delim)
						i += 3
						closed = true
						break
					}
					if rest[i] == '\\' && i+1 < n {
						body.WriteByte(rest[i])
						body.WriteByte(rest[i+1])
						i += 2
						continue
					}
					body.WriteByte(rest[i])
					i++
				}
				if !closed {
					inTriple = delim
				}
				continue
			}

			// Single or double-quoted string
			if rest[i] == '"' || rest[i] == '\'' {
				quote := rest[i]
				if pendingSpace && body.Len() > 0 && !isPythonDelimiterByte(lastByteOf(body.String())) {
					body.WriteByte(' ')
				}
				pendingSpace = false
				body.WriteByte(quote)
				i++
				for i < n {
					if rest[i] == '\\' && i+1 < n {
						body.WriteByte(rest[i])
						body.WriteByte(rest[i+1])
						i += 2
						continue
					}
					body.WriteByte(rest[i])
					if rest[i] == quote {
						i++
						break
					}
					i++
				}
				continue
			}

			// Comment '#'
			if rest[i] == '#' {
				break
			}

			if rest[i] == ' ' || rest[i] == '\t' {
				pendingSpace = true
				i++
				continue
			}

			if isPythonDelimiterByte(rest[i]) {
				pendingSpace = false
				body.WriteByte(rest[i])
				i++
				continue
			}

			if pendingSpace && body.Len() > 0 && !isPythonDelimiterByte(lastByteOf(body.String())) {
				body.WriteByte(' ')
			}
			pendingSpace = false
			body.WriteByte(rest[i])
			i++
		}

		trimmedBody := strings.TrimSpace(body.String())
		if trimmedBody == "" {
			continue
		}
		outLines = append(outLines, strings.Repeat(" ", indentCount)+trimmedBody)
	}

	return strings.Join(outLines, "\n")
}

func isDelimiterByte(b byte) bool {
	switch b {
	case '(', ')', '{', '}', '[', ']', ';', ',':
		return true
	default:
		return false
	}
}

func isPythonDelimiterByte(b byte) bool {
	switch b {
	case '(', ')', '[', ']', ',', ':':
		return true
	default:
		return false
	}
}

func lastByteOf(s string) byte {
	if s == "" {
		return 0
	}
	return s[len(s)-1]
}
