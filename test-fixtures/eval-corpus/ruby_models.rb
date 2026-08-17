# Eval corpus: Ruby — construct-rich sample for the robustness harness.
require "json"
require "net/http"

module Storage
  KEY_PREFIX = "app"

  def self.key_for(name)
    "#{KEY_PREFIX}:#{name}"
  end
end

class User
  attr_reader :name, :email

  def initialize(name, email)
    @name = name
    @email = email
  end

  def valid?
    return false if name.nil? || name.empty?
    return false unless email.include?("@")
    true
  end

  def display_name
    name.split.map(&:capitalize).join(" ")
  end
end

class UserRepository
  def initialize(store)
    @store = store
  end

  def find(user_id)
    @store[user_id]
  end

  def save(user)
    unless user.valid?
      raise ArgumentError, "cannot save an invalid user"
    end
    @store[user.id] = user
  end

  def all
    @store.values
  end

  def admins
    all.select { |user| user.role == "admin" }
  end
end

def route(request)
  case request[:path]
  when "/health"
    { status: 200, body: "ok" }
  when "/users"
    { status: 200, body: "users" }
  else
    { status: 404, body: "not found" }
  end
end

def retry_until_success(times: 3)
  attempt = 0
  begin
    attempt += 1
    yield
  rescue StandardError => e
    puts "attempt #{attempt} failed: #{e.message}"
    retry if attempt < times
    raise
  end
end

def process_users(users)
  users.each do |user|
    next if user.name.start_with?("_")
    puts "processing #{user.name}"
  end
end

def main
  store = {}
  repo = UserRepository.new(store)
  alice = User.new("alice", "alice@example.com")
  bob = User.new("bob", "bob@example.com")
  repo.save(alice)
  repo.save(bob)
  retry_until_success do
    repo.find(alice.id) or raise "lost alice"
  end
  puts repo.all.map(&:name).join(", ")
end

main if $PROGRAM_NAME == __FILE__
