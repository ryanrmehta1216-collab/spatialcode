# Eval corpus: Ruby CLI — loops, singleton methods, rescue/ensure.

class Cli
  def self.run(argv)
    new(argv).start
  end

  def initialize(argv)
    @argv = argv
    @quiet = argv.include?("--quiet")
  end

  def start
    process(@argv)
  rescue ArgumentError => e
    warn "error: #{e.message}"
    1
  ensure
    puts "done" unless @quiet
  end

  private

  def process(args)
    index = 0
    while index < args.length
      arg = args[index]
      case arg
      when "--count"
        count = args[index + 1].to_i
        count.times { puts "tick" }
        index += 2
      when "--help"
        puts usage
        break
      else
        puts "unknown option: #{arg}"
        index += 1
      end
    end
  end

  def usage
    "usage: cli [--count N] [--quiet]"
  end
end

def countdown(start)
  remaining = start
  until remaining.zero?
    puts remaining
    remaining -= 1
  end
  puts "launch"
end

def tail(lines, max)
  result = []
  lines.each do |line|
    result.shift if result.length >= max
    result << line
  end
  result
end

exit Cli.run(ARGV) if $PROGRAM_NAME == __FILE__
