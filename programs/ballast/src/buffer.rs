//! Instruction data built on the stack, for the calls the program sends.

/// Writes `parts` one after another from the start of `buffer`. Returns the bytes written:
/// fewer than the parts hold only if `buffer` is too short, which each caller rules out with
/// a constant bound.
pub(crate) fn write<const N: usize>(buffer: &mut [u8; N], parts: &[&[u8]]) -> usize {
    let bytes = parts.iter().flat_map(|part| part.iter());
    buffer
        .iter_mut()
        .zip(bytes)
        .map(|(to, from)| *to = *from)
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_are_written_in_order_and_counted() {
        let mut buffer = [0; 6];
        assert_eq!(write(&mut buffer, &[&[1, 2], &[], &[3]]), 3);
        assert_eq!(buffer, [1, 2, 3, 0, 0, 0]);
    }

    #[test]
    fn a_short_buffer_takes_what_fits() {
        let mut buffer = [0; 2];
        assert_eq!(write(&mut buffer, &[&[1, 2, 3]]), 2);
        assert_eq!(buffer, [1, 2]);
    }
}
