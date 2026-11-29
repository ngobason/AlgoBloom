export default function StartPage() {
  return (
    <main className="start-page">
      <section className="welcome" aria-labelledby="welcome-title">
        <p className="brand">AlgoBloom</p>
        <h1 id="welcome-title">Từng bước nuôi dưỡng tư duy thuật toán.</h1>
        <p className="intro">Chào mừng bạn đến với không gian dạy và học của AlgoBloom.</p>
        <nav className="start-actions" aria-label="Tài khoản">
          <a className="primary-button" href="#/login">Đăng nhập</a>
          <a className="secondary-button" href="#/register">Tạo tài khoản</a>
        </nav>
      </section>
    </main>
  )
}
