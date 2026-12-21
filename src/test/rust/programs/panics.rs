fn down(n: u8) -> u8 { n - 1 + down(n - 1) }
/* a block comment */
fn main() {
    let e = 3;
    /* é */ let x = e - 2; if x > 5 { } down(x as u8 + 2);
}
