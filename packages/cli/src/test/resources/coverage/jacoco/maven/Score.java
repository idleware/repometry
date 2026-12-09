package example;

public final class Score {
    public int score(int input) {
        if (input > 0) {
            return input;
        }
        return 0;
    }

    public int score(String value) {
        return value.length();
    }
}
