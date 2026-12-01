package handler

import "strings"

// ETagMatches evaluates an HTTP If-None-Match header against currentETag using
// RFC 9110 weak comparison (accepting "*", comma-separated lists, and "W/" prefixes).
func ETagMatches(ifNoneMatchHeader, currentETag string) bool {
	if strings.TrimSpace(ifNoneMatchHeader) == "" || currentETag == "" {
		return false
	}

	target := normalizeWeakETag(currentETag)
	if target == "" {
		return false
	}

	for _, candidate := range splitETagList(ifNoneMatchHeader) {
		if candidate == "*" {
			return true
		}
		if normalizeWeakETag(candidate) == target {
			return true
		}
	}
	return false
}

func normalizeWeakETag(tag string) string {
	trimmed := strings.TrimSpace(tag)
	if after, ok := strings.CutPrefix(trimmed, "W/"); ok {
		trimmed = after
	}
	if len(trimmed) < 2 || trimmed[0] != '"' || trimmed[len(trimmed)-1] != '"' {
		return ""
	}
	return trimmed
}

func splitETagList(header string) []string {
	var tags []string
	var cur strings.Builder
	inQuotes := false
	escaped := false

	for i := 0; i < len(header); i++ {
		ch := header[i]
		if escaped {
			cur.WriteByte(ch)
			escaped = false
			continue
		}
		if ch == '\\' && inQuotes {
			cur.WriteByte(ch)
			escaped = true
			continue
		}
		if ch == '"' {
			inQuotes = !inQuotes
			cur.WriteByte(ch)
			continue
		}
		if ch == ',' && !inQuotes {
			if token := strings.TrimSpace(cur.String()); token != "" {
				tags = append(tags, token)
			}
			cur.Reset()
			continue
		}
		cur.WriteByte(ch)
	}
	if token := strings.TrimSpace(cur.String()); token != "" {
		tags = append(tags, token)
	}
	return tags
}
