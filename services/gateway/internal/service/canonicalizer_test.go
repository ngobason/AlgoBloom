package service_test

import (
	"testing"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

func TestCanonicalSHA256_CPPCommentsAndWhitespace(t *testing.T) {
	base := `#include <bits/stdc++.h>
using namespace std;
int main() {
    int n;
    cin >> n;
    cout << "// not a comment /* keep me */" << n << "\n";
    return 0;
}`

	mutated := `  # include   <bits/stdc++.h>  // header comment
using namespace std;

/* block comment
   spanning multiple lines */
int   main(  )   {
    // inline comment
    int n ;   /* inline block */
    cin >> n ;

    cout << "// not a comment /* keep me */" << n << "\n" ;
    return 0 ;
}
`

	h1 := service.CanonicalSHA256("cpp20", base)
	h2 := service.CanonicalSHA256("cpp20", mutated)
	if len(h1) != 64 {
		t.Fatalf("expected 64-char sha256 hex, got %d (%q)", len(h1), h1)
	}
	if h1 != h2 {
		t.Fatalf("expected identical sha256 for whitespace/comment edits:\nc1=%q\nc2=%q",
			service.CanonicalizeCode("cpp20", base),
			service.CanonicalizeCode("cpp20", mutated),
		)
	}

	// Changing string literal content MUST change the hash.
	changedLiteral := `#include <bits/stdc++.h>
using namespace std;
int main() {
    int n;
    cin >> n;
    cout << "// DIFFERENT string" << n << "\n";
    return 0;
}`
	if service.CanonicalSHA256("cpp20", changedLiteral) == h1 {
		t.Fatal("expected different sha256 when string literal content changes")
	}

	// Changing logic MUST change the hash.
	changedLogic := `#include <bits/stdc++.h>
using namespace std;
int main() {
    int n;
    cin >> n;
    cout << "// not a comment /* keep me */" << n + 1 << "\n";
    return 0;
}`
	if service.CanonicalSHA256("cpp20", changedLogic) == h1 {
		t.Fatal("expected different sha256 when code logic changes")
	}
}

func TestCanonicalSHA256_PythonCommentsStringsAndIndentation(t *testing.T) {
	pyBase := `n = int(input())
# top comment
ans = n // 2
if ans > 0:
    print("# keep inside string", ans)
`

	pyMutated := `
# leading comment
n  =  int( input( ) )   # inline comment

ans = n // 2   

if ans > 0 :
	print("# keep inside string" ,  ans)
`

	h1 := service.CanonicalSHA256("python3", pyBase)
	h2 := service.CanonicalSHA256("python3", pyMutated)
	if h1 != h2 {
		t.Fatalf("expected identical python sha256:\nc1=%q\nc2=%q",
			service.CanonicalizeCode("python3", pyBase),
			service.CanonicalizeCode("python3", pyMutated),
		)
	}

	// Indentation change in Python is semantic and MUST change the hash.
	pyDifferentIndent := `n = int(input())
ans = n // 2
if ans > 0:
        print("# keep inside string", ans)
`
	if service.CanonicalSHA256("python3", pyDifferentIndent) == h1 {
		t.Fatal("expected different sha256 when Python indentation changes")
	}
}
