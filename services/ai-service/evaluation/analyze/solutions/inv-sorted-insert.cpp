#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; cin >> n;
    vector<int> seen;  // values read so far, kept sorted
    long long cnt = 0;
    for (int i = 0; i < n; ++i) {
        int x; cin >> x;
        auto pos = upper_bound(seen.begin(), seen.end(), x);
        cnt += seen.end() - pos;  // earlier values greater than x
        seen.insert(pos, x);
    }
    cout << cnt << "\n";
}
