#include <bits/stdc++.h>
using namespace std;
const long long MOD = 1000000007;
long long ways(int n) {
    if (n <= 1) return 1;
    return (ways(n - 1) + ways(n - 2)) % MOD;
}
int main() {
    int n; cin >> n;
    cout << ways(n) << "\n";
}
