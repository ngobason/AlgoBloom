#include <bits/stdc++.h>
using namespace std;
const long long MOD = 1000000007;
int n;
vector<int> a;
long long go(int i, int rem) {
    if (i == n) return rem == 0 ? 1 : 0;
    long long res = go(i + 1, rem);
    if (a[i] <= rem) res += go(i + 1, rem - a[i]);
    return res % MOD;
}
int main() {
    int s; cin >> n >> s;
    a.resize(n);
    for (auto& x : a) cin >> x;
    cout << go(0, s) << "\n";
}
