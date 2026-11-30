#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; cin >> n;
    vector<long long> a(n);
    for (auto& x : a) cin >> x;
    int b = max(1, (int)sqrt(n));
    vector<long long> blk((n + b - 1) / b, 0);
    for (int i = 0; i < n; ++i) blk[i / b] += a[i];
    int q; cin >> q;
    while (q--) {
        int l, r; cin >> l >> r; --l; --r;
        long long s = 0;
        while (l <= r && l % b != 0) s += a[l++];
        while (l + b - 1 <= r) { s += blk[l / b]; l += b; }
        while (l <= r) s += a[l++];
        cout << s << "\n";
    }
}
