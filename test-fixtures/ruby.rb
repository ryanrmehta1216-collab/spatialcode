# SpatialCode Test Fixture: Ruby
# ===============================
#
# Navigate your cursor to each line marked with [DEPTH N].
# You should hear distinct spatial audio cues for each depth level.
#
# Ruby uses 'end' to close blocks — every do/end or def/end pair
# creates scope depth.

# [DEPTH 0] Top-level — center, bright tone

module AppConfig
  # [DEPTH 1] Inside module
  VERSION = "1.0.0"

  def self.configure
    # [DEPTH 2] Inside class method
    yield if block_given?
  end
end

class UserService
  # [DEPTH 1] Inside class
  attr_reader :users

  def initialize
    # [DEPTH 2] Inside method
    @users = []
    @cache = {}
  end

  def add_user(name, role = "viewer")
    # [DEPTH 2] Inside method
    user = { name: name, role: role }

    if name.nil? || name.empty?
      # [DEPTH 3] Inside if
      raise ArgumentError, "Name is required"
    end

    @users << user

    @cache[name] = user

    # Block with do/end
    @users.each do |u|
      # [DEPTH 3] Inside do block
      if u[:name] == name
        # [DEPTH 4] Inside nested if
        puts "User #{name} added successfully"
      end
    end
  end

  def find_user(name)
    # [DEPTH 2] Inside method
    @users.each do |u|
      # [DEPTH 3] Inside block
      if u[:name] == name
        # [DEPTH 4] Inside if
        return u
      end
    end
    nil
  end

  def process_batch(names)
    # [DEPTH 2] Inside method
    begin
      # [DEPTH 3] Inside begin
      names.each do |name|
        # [DEPTH 4] Inside each block
        unless name.empty?
          # [DEPTH 5] Inside unless
          add_user(name)
        end
      end
    rescue => e
      # [DEPTH 3] Inside rescue
      puts "Error: #{e.message}"
    ensure
      # [DEPTH 3] Inside ensure
      puts "Batch processing complete"
    end
  end

  def find_by_role(role)
    # [DEPTH 2] Inside method
    @users.select do |u|
      # [DEPTH 3] Inside select block
      u[:role] == role
    end
  end
end

# Top-level method
def main
  # [DEPTH 1] Inside method
  service = UserService.new
  service.add_user("Alice", "admin")
  service.process_batch(["Bob", "Charlie"])
end
