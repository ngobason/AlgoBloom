#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; long long s; cin >> n >> s;
    vector<long long> p(n + 1, 0);
    for (int i = 1; i <= n; ++i) { long long x; cin >> x; p[i] = p[i - 1] + x; }
    int best = 0;
    for (int r = 1; r <= n; ++r) {
        // smallest l with p[r] - p[l] <= s
        int l = lower_bound(p.begin(), p.begin() + r + 1, p[r] - s) - p.begin();
        best = max(best, r - l);
    }
    cout << best << "\n";
}
