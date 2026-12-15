#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum RecoveryOperation {
    MarketSnapshot = 0x1_u8,
    MarketCatalog = 0x2_u8,
    AccountSnapshot = 0x3_u8,
    PublicReplay = 0x4_u8,
    PrivateReplay = 0x5_u8,
    #[default]
    NullVal = 0xff_u8,
}
impl From<u8> for RecoveryOperation {
    #[inline]
    fn from(v: u8) -> Self {
        match v {
            0x1_u8 => Self::MarketSnapshot,
            0x2_u8 => Self::MarketCatalog,
            0x3_u8 => Self::AccountSnapshot,
            0x4_u8 => Self::PublicReplay,
            0x5_u8 => Self::PrivateReplay,
            _ => Self::NullVal,
        }
    }
}
impl From<RecoveryOperation> for u8 {
    #[inline]
    fn from(v: RecoveryOperation) -> Self {
        match v {
            RecoveryOperation::MarketSnapshot => 0x1_u8,
            RecoveryOperation::MarketCatalog => 0x2_u8,
            RecoveryOperation::AccountSnapshot => 0x3_u8,
            RecoveryOperation::PublicReplay => 0x4_u8,
            RecoveryOperation::PrivateReplay => 0x5_u8,
            RecoveryOperation::NullVal => 0xff_u8,
        }
    }
}
impl core::str::FromStr for RecoveryOperation {
    type Err = ();

    #[inline]
    fn from_str(v: &str) -> core::result::Result<Self, Self::Err> {
        match v {
            "MarketSnapshot" => Ok(Self::MarketSnapshot),
            "MarketCatalog" => Ok(Self::MarketCatalog),
            "AccountSnapshot" => Ok(Self::AccountSnapshot),
            "PublicReplay" => Ok(Self::PublicReplay),
            "PrivateReplay" => Ok(Self::PrivateReplay),
            _ => Ok(Self::NullVal),
        }
    }
}
impl core::fmt::Display for RecoveryOperation {
    #[inline]
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::MarketSnapshot => write!(f, "MarketSnapshot"),
            Self::MarketCatalog => write!(f, "MarketCatalog"),
            Self::AccountSnapshot => write!(f, "AccountSnapshot"),
            Self::PublicReplay => write!(f, "PublicReplay"),
            Self::PrivateReplay => write!(f, "PrivateReplay"),
            Self::NullVal => write!(f, "NullVal"),
        }
    }
}
