//! Generates the JavaScript glue without installing wasm-bindgen-cli.
//! Usage: bindgen <input.wasm> <output-dir>

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let (Some(input), Some(out)) = (args.next(), args.next()) else {
        return Err("usage: bindgen <input.wasm> <output-dir>".into());
    };
    wasm_bindgen_cli_support::Bindgen::new()
        .input_path(std::path::PathBuf::from(input))
        .web(true)?
        .typescript(false)
        .generate(std::path::PathBuf::from(out))?;
    Ok(())
}
