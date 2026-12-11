module Calculator
  def self.adjust(value)
    if value > 0
      value + 1
    else
      value - 1
    end
  end
end
