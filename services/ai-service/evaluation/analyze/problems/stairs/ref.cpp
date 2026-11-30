#include <bits/stdc++.h>
using namespace std;
int main() {
    const long long MOD = 1000000007;
    int n; scanf("%d", &n);
    long long a = 1, b = 1;  // ways(0), ways(1)
    for (int i = 2; i <= n; ++i) { long long c = (a + b) % MOD; a = b; b = c; }
    printf("%lld\n", b);
}
