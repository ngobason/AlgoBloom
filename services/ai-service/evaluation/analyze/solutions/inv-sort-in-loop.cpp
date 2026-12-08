#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; cin >> n;
    vector<int> a(n);
    for (auto& x : a) cin >> x;
    long long cnt = 0;
    for (int i = 1; i < n; ++i) {
        vector<int> before(a.begin(), a.begin() + i);
        sort(before.begin(), before.end());
        cnt += before.end() - upper_bound(before.begin(), before.end(), a[i]);
    }
    cout << cnt << "\n";
}
