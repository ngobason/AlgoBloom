#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; cin >> n;
    vector<int> a(n);
    for (auto& x : a) cin >> x;
    long long cnt = 0;
    for (int j = 0; j < n; ++j) {
        long long smaller = 0, larger = 0;
        for (int i = 0; i < j; ++i) if (a[i] < a[j]) smaller++;
        for (int k = j + 1; k < n; ++k) if (a[k] > a[j]) larger++;
        cnt += smaller * larger;
    }
    cout << cnt << "\n";
}
