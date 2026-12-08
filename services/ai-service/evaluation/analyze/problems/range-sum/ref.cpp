#include <bits/stdc++.h>
using namespace std;
int main() {
    int n; scanf("%d", &n);
    vector<long long> p(n + 1, 0);
    for (int i = 1; i <= n; ++i) { long long x; scanf("%lld", &x); p[i] = p[i - 1] + x; }
    int q; scanf("%d", &q);
    while (q--) { int l, r; scanf("%d %d", &l, &r); printf("%lld\n", p[r] - p[l - 1]); }
}
