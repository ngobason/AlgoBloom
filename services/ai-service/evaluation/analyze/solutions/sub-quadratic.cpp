#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; long long s; cin >> n >> s;
    vector<long long> a(n);
    for (auto& x : a) cin >> x;
    int best = 0;
    for (int i = 0; i < n; ++i) {
        long long sum = 0;
        for (int j = i; j < n; ++j) {
            sum += a[j];
            if (sum > s) break;
            best = max(best, j - i + 1);
        }
    }
    cout << best << "\n";
}
