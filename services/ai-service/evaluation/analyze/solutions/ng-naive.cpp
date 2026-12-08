#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; cin >> n;
    vector<long long> a(n);
    for (auto& x : a) cin >> x;
    for (int i = 0; i < n; ++i) {
        int ans = -1;
        for (int j = i + 1; j < n; ++j)
            if (a[j] > a[i]) { ans = j + 1; break; }
        cout << ans << (i + 1 == n ? '\n' : ' ');
    }
}
