class Mizan < Formula
  desc "Local-first headless AI control plane, SQLite FTS5 MCP hub & daemon"
  homepage "https://github.com/csa7mdm/mizan"
  url "https://registry.npmjs.org/mizan-os/-/mizan-os-1.7.0.tgz"
  sha256 "10e6c8605129251c6239b41748b9c000bf45f1709e02f8073211393ac030b177"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  test do
    assert_match "mizan.daemon.status.v1", shell_output("#{bin}/mizan daemon status --json")
  end
end
