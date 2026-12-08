#include <bits/stdc++.h>
using namespace std;
const long long MOD = 1000000007;
typedef array<array<long long, 2>, 2> M;
M mul(const M& x, const M& y) {
    M z{};
    for (int i = 0; i < 2; ++i)
        for (int j = 0; j < 2; ++j)
            for (int k = 0; k < 2; ++k) z[i][j] = (z[i][j] + x[i][k] * y[k][j]) % MOD;
    return z;
}
int main() {
    long long n; cin >> n;
    M r{}, m{};
    r[0][0] = r[1][1] = 1;
    m[0][0] = m[0][1] = m[1][0] = 1;
    for (long long e = n; e > 0; e >>= 1) {
        if (e & 1) r = mul(r, m);
        m = mul(m, m);
    }
    cout << r[0][0] << "\n";
}
