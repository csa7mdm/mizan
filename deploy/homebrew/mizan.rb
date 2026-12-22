class Mizan < Formula
  desc "Local-first headless AI control plane, SQLite FTS5 MCP hub & daemon"
  homepage "https://github.com/csa7mdm/mizan"
  url "https://registry.npmjs.org/mizan-os/-/mizan-os-1.7.0.tgz"
  sha256 "ad2e7e3cce67adae3b70e54b2a27b04b00e9f38c82872a940e36ccc2c8b9a2aa"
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
