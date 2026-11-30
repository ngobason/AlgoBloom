#include <bits/stdc++.h>
using namespace std;
int main() {
    const long long MOD = 1000000007;
    int n, s; cin >> n >> s;
    vector<long long> f(s + 1, 0);
    f[0] = 1;
    for (int i = 0; i < n; ++i) {
        int x; cin >> x;
        for (int t = s; t >= x; --t) f[t] = (f[t] + f[t - x]) % MOD;
    }
    cout << f[s] << "\n";
}
