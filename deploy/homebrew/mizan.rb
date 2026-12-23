class Mizan < Formula
  desc "Local-first headless AI control plane, SQLite FTS5 MCP hub & daemon"
  homepage "https://github.com/csa7mdm/mizan"
  url "https://registry.npmjs.org/mizan-os/-/mizan-os-1.7.2.tgz"
  sha256 "da0770474256726cbb1bf0082f4cac500c870db010e63463a9d62a3d022d05c5"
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
